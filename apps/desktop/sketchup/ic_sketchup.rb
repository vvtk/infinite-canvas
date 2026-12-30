# Keep diagnostics independent of the extension's dependencies and transport.
module InfiniteCanvasStartup
  def self.record(phase, error = nil)
    @phase = phase
    return unless RUBY_PLATFORM.include?('darwin')
    require 'json'
    root = File.join(Dir.home, '.infinite-canvas', 'sketchup')
    path = File.join(root, "startup-#{Process.pid}.json")
    kind = case error
           when nil then nil
           when LoadError then 'dependency'
           when SyntaxError then 'syntax'
           when Errno::EACCES, Errno::EPERM then 'permission'
           when SystemCallError then 'system'
           else 'runtime'
           end
    tmp = "#{path}.#{Process.clock_gettime(Process::CLOCK_MONOTONIC, :nanosecond)}.tmp"
    File.open(tmp, 'wbx', 0600) do |file|
      file.write(JSON.generate(pid: Process.pid, step: phase, startupError: kind))
    end
    File.rename(tmp, path)
    if phase == :extension_loader && !error
      at_exit do
        File.delete(path)
      rescue SystemCallError
        nil
      end
    end
  rescue StandardError, ScriptError
    # A diagnostic failure must never block extension loading.
  end

  def self.track(phase)
    record(phase)
    yield
  rescue StandardError, ScriptError => error
    record(@phase, error)
    raise
  end
end

InfiniteCanvasStartup.track(:extension_loader) do
  require 'sketchup'
  require 'extensions'

  unless file_loaded?(__FILE__)
    extension = SketchupExtension.new('无限画布 SketchUp', 'ic_sketchup/main')
    extension.version = '0.5.0'
    extension.description = '无限画布本机建模连接（基于 sketchup-mcp2）'
    InfiniteCanvasStartup.record(:extension_register)
    Sketchup.register_extension(extension, true)
    file_loaded(__FILE__)
  end
end
