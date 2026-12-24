module InfiniteCanvasSketchup
  class CameraInput < StandardError; end

  module CameraTools
    def camera_info(camera)
      info = { 'eye' => camera.eye.to_a.map(&:to_mm), 'target' => camera.target.to_a.map(&:to_mm),
               'up' => camera.up.to_a, 'perspective' => camera.perspective?, 'aspect_ratio' => camera.aspect_ratio }
      if camera.perspective?
        info.merge('fov' => camera.fov, 'fov_is_height' => camera.fov_is_height?)
      else
        info.merge('height_mm' => camera.height.to_mm)
      end
    end

    def build_camera(data)
      eye = Geom::Point3d.new(data.fetch('eye').map(&:mm))
      target = Geom::Point3d.new(data.fetch('target').map(&:mm))
      eye.z = data['eye_height_mm'].mm if data['eye_height_mm']
      target.z = eye.z if data['level']
      up = Geom::Vector3d.new(data.fetch('up', [0, 0, 1]))
      raise CameraInput, 'direction' if eye == target || !up.valid? || up.parallel?(target - eye)
      perspective = data.fetch('perspective', true)
      camera = Sketchup::Camera.new(eye, target, up, perspective)
      ratio = data.fetch('aspect_ratio', 16.0 / 9).to_f
      camera.aspect_ratio = ratio
      if perspective
        raise CameraInput, 'lens' if data['height_mm'] || (data['horizontal_fov'] && data['focal_length_mm'])
        # Horizontal field of view, or equivalent focal length on a 36 mm frame.
        half = data['horizontal_fov'] ? Math.tan(data['horizontal_fov'].degrees / 2) : 18.0 / data.fetch('focal_length_mm', 35)
        half /= ratio if camera.fov_is_height?
        angle = (2 * Math.atan(half)).radians
        raise CameraInput, 'lens' unless (1..120).cover?(angle)
        camera.fov = angle
      else
        raise CameraInput, 'lens' if !data['height_mm'] || data['horizontal_fov'] || data['focal_length_mm']
        camera.height = data['height_mm'].mm
      end
      camera
    rescue ArgumentError, TypeError, KeyError
      raise CameraInput, 'camera'
    end

    # View#camera is a live handle. Assigning a new camera mutates it in SketchUp 2025.
    def copy_camera(source)
      raise CameraInput, 'camera' if source.is_2d?
      copy = Sketchup::Camera.new(source.eye, source.target, source.up, source.perspective?)
      copy.aspect_ratio = source.aspect_ratio
      if source.perspective?
        copy.image_width = source.image_width if source.image_width > 0
        copy.fov = source.fov
      else
        copy.height = source.height
      end
      copy
    end

    def with_camera(view, camera)
      original = copy_camera(view.camera)
      begin
        view.camera = camera
        yield
      ensure
        view.camera = original
      end
    end

    def current_image(size)
      { 'max_size' => size, 'style' => 'default', 'view_preset' => 'current',
        'zoom_extents' => false, 'restore_view' => false }
    end

    def preview_camera(model, data)
      name = data.fetch('scene_name')
      page = model.pages.find { |p| p.name == name }
      raise CameraInput, 'scene' unless !!page == data.fetch('update_scene', false)
      camera = build_camera(data)
      view = model.active_view
      result = with_camera(view, camera) { yield current_image(400) }
      id = SecureRandom.uuid
      @candidate = { id: id, name: name, page: page, camera: camera, original: camera_info(view.camera), guid: model.guid }
      result.merge('candidate_id' => id, 'camera' => camera_info(camera), 'scene_name' => name)
    end

    # Only commit the camera that was actually rendered, never a replacement supplied by the caller.
    def confirm_camera(model, id)
      shot = @candidate
      view = model.active_view
      raise CameraInput, 'stale' unless shot && shot[:id] == id
      @candidate = nil
      page = model.pages.find { |p| p.name == shot[:name] }
      raise CameraInput, 'stale' unless page == shot[:page] && shot[:guid] == model.guid &&
                                       !model.modified? && camera_info(view.camera) == shot[:original]
      original = copy_camera(view.camera)
      model.start_operation('保存取景相机', true)
      begin
        view.camera = shot[:camera]
        if page
          raise 'update' unless page.update(PAGE_USE_CAMERA)
        else
          page = model.pages.add(shot[:name], PAGE_USE_CAMERA)
        end
        raise 'camera' unless page && page.name == shot[:name] && page.use_camera?
        raise 'commit' unless model.commit_operation
      rescue StandardError
        model.abort_operation
        view.camera = original
        raise
      end
      { 'scene_name' => page.name, 'camera' => camera_info(page.camera) }
    end
  end
end
