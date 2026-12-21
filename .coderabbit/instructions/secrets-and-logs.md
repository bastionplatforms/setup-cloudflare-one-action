---
id: secrets-and-logs
name: Secrets and public job logs
paths:
  - 'src/**'
---

This action runs with sudo on other people's CI runners, and job logs of
public repositories are public. Flag a change that:

- Passes the service token secret, or any value from `additional-mdm-config`
  whose key is secret, on a command line, in a log line, in an error message,
  or into a file that is not `0600 root:root`.
- Runs `warp-cli settings` without `silent: true`; it prints the full
  configuration.
- Logs organization data the caller did not supply, such as the names or IDs
  of virtual networks other than the requested one, outside `core.debug`.
- Calls `child_process` directly instead of going through `CommandRunner`, or
  polls without the `WaitClock`; both seams keep the flow testable.
