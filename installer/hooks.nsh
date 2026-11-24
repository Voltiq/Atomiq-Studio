; Extra install steps for Atomiq Studio's NSIS installer (wired up in tauri.conf.json).
;
; Adds Atomiq Studio for SQLite and DuckDB files. It never replaces an app already
; chosen for them; where none is, Windows uses this one (an OpenWithProgids entry):
;   - "Open with Atomiq Studio" on the right-click menu of those files
;   - Atomiq Studio in their "Open with" list
; Everything goes under HKCU, so no administrator rights are needed, and the
; uninstaller removes it. The app opens whatever file it's started with (see
; src-tauri/src/launch.rs); a second launch hands the file to the open window.

!define AQ_PROGID "AtomiqStudio.Database"
!define AQ_MENU_TEXT "Open with Atomiq Studio"
!define AQ_EXE "$INSTDIR\${MAINBINARYNAME}.exe"

!macro AQ_ADD_EXT EXT
  WriteRegStr HKCU "Software\Classes\${EXT}\OpenWithProgids" "${AQ_PROGID}" ""
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\${EXT}\shell\AtomiqStudio" "" "${AQ_MENU_TEXT}"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\${EXT}\shell\AtomiqStudio" "Icon" "${AQ_EXE},0"
  WriteRegStr HKCU "Software\Classes\SystemFileAssociations\${EXT}\shell\AtomiqStudio\command" "" '"${AQ_EXE}" "%1"'
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" "${EXT}" ""
!macroend

!macro AQ_REMOVE_EXT EXT
  DeleteRegValue HKCU "Software\Classes\${EXT}\OpenWithProgids" "${AQ_PROGID}"
  DeleteRegKey /ifempty HKCU "Software\Classes\${EXT}\OpenWithProgids"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\${EXT}\shell\AtomiqStudio"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\${AQ_PROGID}" "" "Database file"
  WriteRegStr HKCU "Software\Classes\${AQ_PROGID}\DefaultIcon" "" "${AQ_EXE},0"
  WriteRegStr HKCU "Software\Classes\${AQ_PROGID}\shell\open\command" "" '"${AQ_EXE}" "%1"'
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "Atomiq Studio"
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" '"${AQ_EXE}" "%1"'
  !insertmacro AQ_ADD_EXT ".db"
  !insertmacro AQ_ADD_EXT ".sqlite"
  !insertmacro AQ_ADD_EXT ".sqlite3"
  !insertmacro AQ_ADD_EXT ".db3"
  !insertmacro AQ_ADD_EXT ".duckdb"
  !insertmacro AQ_ADD_EXT ".ddb"
  ; Tell Explorer the associations changed, so the menus show without signing out.
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro AQ_REMOVE_EXT ".db"
  !insertmacro AQ_REMOVE_EXT ".sqlite"
  !insertmacro AQ_REMOVE_EXT ".sqlite3"
  !insertmacro AQ_REMOVE_EXT ".db3"
  !insertmacro AQ_REMOVE_EXT ".duckdb"
  !insertmacro AQ_REMOVE_EXT ".ddb"
  DeleteRegKey HKCU "Software\Classes\${AQ_PROGID}"
  DeleteRegKey HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
