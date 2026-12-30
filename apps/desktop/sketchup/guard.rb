# Loaded after the upstream handlers, in a namespace private to this extension.
module InfiniteCanvasSketchup
  module Guard
    include CameraTools

    def same_model?(model, target)
      return false unless model && !model.path.empty? && File.file?(target)
      File.identical?(model.path, target) && !File.symlink?(target) && File.stat(target).nlink == 1
    end

    # macOS can activate the new document on a later UI turn. Never wait on this timer.
    def open_on_mac(op, target, data, model)
      request = data['operationId']
      return { error: 'instance_changed', not_started: true } unless data['pid'] == Process.pid
      return { error: 'operation', not_started: true } unless request
      @opening ||= {}
      entry = @opening[target]
      if op == 'open_request' && (!entry || entry[:id] != request)
        return { error: 'unsaved', not_started: true } if model && model.modified? && !same_model?(model, target)
        if data['blank']
          require 'digest/sha2'
          template = Sketchup.template
          return { error: 'template', not_started: true } unless template && File.file?(template)
          return { error: 'wrong_document', not_started: true } if File.exist?(target)
          File.open(target, 'wbx') { |file| IO.copy_stream(template, file) }
          digest = Digest::SHA256.file(template).hexdigest
          return { error: 'wrong_document' } unless Digest::SHA256.file(target).hexdigest == digest
        end
        stat = File.lstat(target)
        return { error: 'wrong_document', not_started: true } unless stat.file? && stat.nlink == 1
        return { error: 'permission', not_started: true } unless File.writable?(target)
        entry = @opening[target] = { id: request, digest: digest, dev: stat.dev, ino: stat.ino }
        unless same_model?(model, target)
          entry[:dispatched] = true
          unless Sketchup.open_file(target)
            entry[:rejected] = true
            return { error: 'open_rejected' }
          end
          return { ok: true, value: { state: 'accepted', dispatched: true } }
        end
      end
      return { error: 'instance_changed' } unless entry && entry[:id] == request
      unless same_model?(model, target)
        return { error: 'open_rejected' } if entry[:rejected]
        return { ok: true, value: { dispatched: !!entry[:dispatched], state: model && !model.path.empty? ? 'wrong_document' : 'waiting' } }
      end
      stat = File.stat(target)
      return { error: 'wrong_document' } unless stat.dev == entry[:dev] && stat.ino == entry[:ino]
      return { error: 'permission' } unless File.writable?(target)
      if entry[:digest]
        return { error: 'operation' } if entry[:initializing]
        return { error: 'unsaved' } if model.modified?
        return { ok: true, value: { state: 'active', dispatched: !!entry[:dispatched], templateDigest: entry[:digest] } }
      end
      @candidate = nil unless @bound_model.equal?(model)
      @bound_model = model
      { ok: true, value: { state: 'bound', dispatched: !!entry[:dispatched] } }
    end

    # Dispatch runs on SketchUp's UI timer. No separate check/use round trip.
    def call_handler(tool, params)
      return { error: 'operation' } unless tool == 'canvas_sketchup'
      op, target, data = params.values_at('op', 'target', 'data')
      model = Sketchup.active_model
      if op == 'ready'
        return { ok: true, value: { pid: Process.pid, instance: INSTANCE, guard: 9, version: Core::Compat::SERVER_VERSION,
                                    major: Sketchup.version.to_i, screenshot: Sketchup::View.method_defined?(:write_image) } }
      end
      mac = Sketchup.platform == :platform_osx
      return { error: mac ? 'instance_changed' : 'switched', not_started: true } unless data.delete('instance') == INSTANCE
      return open_on_mac(op, target, data, model) if mac && %w[open_request open_status].include?(op)
      if mac && op == 'new'
        entry = @opening && @opening[target]
        return { error: 'wrong_document', not_started: true } unless params['ticket'].to_s.match?(/\A[0-9a-f-]{36}\z/) &&
          data['launched'] && entry && entry[:digest] &&
          !entry[:initializing] && entry[:id] == data['operationId'] && entry[:digest] == data['templateDigest'] && data['pid'] == Process.pid &&
          same_model?(model, target) && !model.modified? && File.stat(target).ino == entry[:ino] && File.stat(target).dev == entry[:dev]
      end
      if op == 'active'
        return { ok: true, value: { path: model&.path, modified: !!model&.modified? } }
      end
      if data['launched'] && (op == 'new' || op == 'open')
        # The command line already opened the copy. Never switch files or clear a changed model.
        return { error: 'switched' } unless same_model?(model, target)
        return { error: 'busy' } if model.modified?
        if op == 'new'
          require 'digest/sha2'
          return { error: 'switched' } unless Digest::SHA256.file(target).hexdigest == data['templateDigest']
        end
      elsif op == 'open' || op == 'new'
        return { error: 'save' } if op == 'new' && File.exist?(target)
        unless same_model?(model, target)
          return { error: 'unsaved', not_started: true } if model && model.modified?
          if op == 'new'
            # On Windows file_new can return before the active model changes.
            # Open a private copy instead; never clear the active untitled document.
            template = Sketchup.template
            return { error: 'template', not_started: true } unless template && File.file?(template)
            File.open(target, 'wbx') { |file| IO.copy_stream(template, file) }
          end
          return { error: 'switched' } unless Sketchup.open_file(target)
          model = Sketchup.active_model
        end
      end
      return { error: 'switched', not_started: true } unless same_model?(model, target)
      return { error: 'permission', not_started: true } unless File.writable?(target)
      case op
      when 'open', 'new'
        if op == 'new'
          entry[:initializing] = true if mac
          model.entities.clear! unless model.entities.length.zero?
          return { error: 'switched' } unless Sketchup.active_model.equal?(model) && same_model?(model, target)
          return { error: 'save' } unless model.entities.length.zero? && model.save && !model.modified?
          if mac
            stat = File.stat(target)
            entry.update(digest: nil, dev: stat.dev, ino: stat.ino)
          end
        end
        @candidate = nil unless @bound_model.equal?(model)
        @bound_model = model
        value = true
      else
        return { error: 'switched', not_started: true } unless @bound_model.equal?(model)
        if op == 'list_scenes'
          value = { 'current' => camera_info(model.active_view.camera),
                    'scenes' => model.pages.map { |p| { 'name' => p.name, 'camera' => p.use_camera? ? camera_info(p.camera) : nil } } }
        elsif op == 'preview_camera'
          @candidate = nil
          return { error: 'busy' } if model.modified?
          return { error: 'version' } unless model.active_view.respond_to?(:write_image)
          value = preview_camera(model, data) { |options| super('get_viewport_screenshot', options) }
        elsif op == 'confirm_camera'
          value = confirm_camera(model, data['candidate_id'])
          return { error: 'switched' } unless Sketchup.active_model.equal?(model) && same_model?(model, target)
          return { error: 'save' } unless model.save && !model.modified?
        elsif op == 'save'
          return { error: 'save' } unless model.save && !model.modified?
          value = true
        elsif op == 'get_viewport_screenshot'
          return { error: 'version' } unless model.active_view.respond_to?(:write_image)
          # The bridge calls the Ruby handler directly, bypassing the upstream Python defaults.
          return { error: 'busy' } unless model.active_view.camera
          preset = data.fetch('view_preset', 'current')
          zoom = data.fetch('zoom_extents', false)
          size = data.fetch('max_size', 800)
          if data['scene_name']
            page = model.pages.find { |p| p.name == data['scene_name'] }
            raise CameraInput, 'scene' unless page && page.use_camera? && preset == 'current' && !zoom
            value = with_camera(model.active_view, page.camera) { super(op, current_image(size)) }
          else
            value = super(op, current_image(size).merge('view_preset' => preset, 'zoom_extents' => zoom,
                                                        'restore_view' => preset != 'current' || zoom))
          end
        else
          @candidate = nil unless %w[get_model_info list_components get_component_info find_components get_selection list_layers].include?(op)
          before_guid = model.guid if op == 'eval_ruby'
          value = super(op, data)
          if op == 'get_model_info'
            value.delete('path')
            value['modified'] = model.modified?
          end
        end
      end
      return { error: 'switched' } unless Sketchup.active_model.equal?(model) && same_model?(model, target)
      # Persist before the socket reply: the stdio bridge may already be gone.
      ticket = params['ticket']
      if ticket.is_a?(String) && ticket.match?(/\A[0-9a-f-]{36}\z/)
        folder = File.join(ENV['USERPROFILE'] || Dir.home, '.infinite-canvas', 'sketchup', 'acks')
        path = File.join(folder, ticket + '.json')
        begin
          File.open(path + '.ruby', 'wb', 0600) { |file| file.write(JSON.generate(outcome: 'completed', value: value)) }
          File.rename(path + '.ruby', path)
        rescue SystemCallError
          # The bridge also persists a successfully delivered reply.
        end
      end
      { ok: true, value: value }
    rescue CameraInput => error
      { error: 'parameters', field: error.message, not_started: true }
    rescue Core::StructuredError => error
      # eval_ruby wraps the script exception. Never return its source, paths or backtrace.
      return { error: 'image_size' } if op != 'eval_ruby' && error.message.include?('screenshot too large')
      return { error: 'parameters', not_started: true } if error.code == -32602 && op != 'eval_ruby'
      cause = error.cause
      return { error: 'operation' } unless op == 'eval_ruby' && cause
      return { error: 'switched' } unless Sketchup.active_model.equal?(model) && @bound_model.equal?(model) && same_model?(model, target)
      page_camera = cause.is_a?(NoMethodError) && cause.name == :camera= && cause.receiver.is_a?(Sketchup::Page)
      frame = cause.backtrace_locations&.find { |location| location.path == '(eval)' }
      line = frame&.lineno || (cause.message[/\A\(eval\):(\d+):/, 1].to_i if cause.is_a?(SyntaxError))
      hint = case cause.message
             when /wrong number of arguments/ then 'arity'
             when /Geom::Vector3d|Vector3d/i then 'vector'
             when /Point3d/i then 'point'
             end
      { error: 'ruby', kind: page_camera ? 'page_camera' : cause.class.name, line: line, hint: hint,
        modified: model.modified? || before_guid != model.guid }
    rescue StandardError, ScriptError, SystemStackError
      { error: 'operation' }
    end
  end

  Handlers::Dispatch.singleton_class.prepend(Guard)
  INSTANCE = SecureRandom.uuid.freeze
  root = File.join(ENV['USERPROFILE'] || Dir.home, '.infinite-canvas', 'sketchup')
  InfiniteCanvasStartup.record(:extension_auth) if defined?(InfiniteCanvasStartup)
  config = Core::Config
  config.load_from_defaults!
  config.host = '127.0.0.1'
  config.port = 0
  config.eval_enabled = true
  config.log_to_file = false
  config.load_token!(File.join(root, 'auth_token'))
  InfiniteCanvasStartup.record(:extension_listen) if defined?(InfiniteCanvasStartup)
  server = Core::Server.new
  server.start
  InfiniteCanvasStartup.record(:extension_publish) if defined?(InfiniteCanvasStartup)
  port = server.instance_variable_get(:@server).local_address.ip_port
  endpoint = File.join(root, "instance-#{Process.pid}.json")
  File.write(endpoint + '.tmp', JSON.generate(port: port))
  File.rename(endpoint + '.tmp', endpoint)
  InfiniteCanvasStartup.record(:extension_ready) if defined?(InfiniteCanvasStartup)
  at_exit { File.delete(endpoint) if File.exist?(endpoint) }
end
