use framework "Foundation"
use scripting additions

property nodeExecutable : __TUTTI_NODE_EXECUTABLE_STRING__
property cliEntrypoint : __TUTTI_CLI_ENTRYPOINT_STRING__
property projectsUrl : "tenso://projects"

on launchTutti(targetUrl)
  set task to current application's NSTask's alloc()'s init()
  task's setLaunchPath:nodeExecutable
  task's setArguments:{cliEntrypoint, "internal", "desktop-open", targetUrl}
  task's setStandardInput:(current application's NSFileHandle's fileHandleWithNullDevice())
  task's setStandardOutput:(current application's NSFileHandle's fileHandleWithNullDevice())
  task's setStandardError:(current application's NSFileHandle's fileHandleWithNullDevice())
  task's |launch|()
end launchTutti

on run
  launchTutti(projectsUrl)
end run

on open location targetUrl
  launchTutti(targetUrl)
end open location
