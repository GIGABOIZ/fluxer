!macro customHeader
  !ifdef MUI_BGCOLOR
    !undef MUI_BGCOLOR
  !endif
  !define MUI_BGCOLOR 08080A
  !ifdef MUI_TEXTCOLOR
    !undef MUI_TEXTCOLOR
  !endif
  !define MUI_TEXTCOLOR FFFFFF
  !ifdef MUI_WELCOMEPAGE_TITLE
    !undef MUI_WELCOMEPAGE_TITLE
  !endif
  !define MUI_WELCOMEPAGE_TITLE "Welcome to SYNC Desktop"
  !ifdef MUI_WELCOMEPAGE_TEXT
    !undef MUI_WELCOMEPAGE_TEXT
  !endif
  !define MUI_WELCOMEPAGE_TEXT "Fast, private communication for communities, friends, and gamers.$\r$\n$\r$\nPure black. Yellow energy. Always synced."
  !ifdef MUI_FINISHPAGE_RUN_TEXT
    !undef MUI_FINISHPAGE_RUN_TEXT
  !endif
  !define MUI_FINISHPAGE_RUN_TEXT "Launch SYNC now"
!macroend

!macro customInstall
  WriteRegStr HKCU "Software\GIGABOIZ\SYNC" "InstallDir" "$INSTDIR"
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\GIGABOIZ\SYNC"
!macroend
