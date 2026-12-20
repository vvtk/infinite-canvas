require 'sketchup'
require 'extensions'

unless file_loaded?(__FILE__)
  extension = SketchupExtension.new('无限画布 SketchUp', 'ic_sketchup/main')
  extension.version = '0.5.0'
  extension.description = '无限画布本机建模连接（基于 sketchup-mcp2）'
  Sketchup.register_extension(extension, true)
  file_loaded(__FILE__)
end
