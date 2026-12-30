; 在安装完成页及静默更新的 --force-run 之前检查实际落盘的程序。
!macro customInstall
  ${StdUtils.HashFile} $0 "SHA2-256" "$INSTDIR\resources\app.asar"
  ${If} $0 != "${CANVAS_ASAR_SHA256}"
  ${OrIfNot} ${FileExists} "$INSTDIR\resources\app.asar.unpacked\cli\dist\index.js"
    MessageBox MB_OK|MB_ICONSTOP "无限画布安装文件不完整，已停止启动。请退出无限画布，使用官方完整安装包重新安装到原位置。无需删除工作区。"
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend
