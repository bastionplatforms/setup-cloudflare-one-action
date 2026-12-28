# setup-cloudflare-one-action

[![CI](https://github.com/bastionplatforms/setup-cloudflare-one-action/actions/workflows/ci.yml/badge.svg)](https://github.com/bastionplatforms/setup-cloudflare-one-action/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Install, configure and connect the [Cloudflare One client](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/)
(formerly WARP) on Linux GitHub Actions runners, so a job can reach private
services behind Cloudflare Zero Trust. The device enrolls with an Access
service token and is deregistered when the job ends.

## Quick start

```yaml
jobs:
  integration-tests:
    runs-on: ubuntu-latest
    steps:
      - uses: bastionplatforms/setup-cloudflare-one-action@v1
        with:
          organization: my-team
          auth-client-id: ${{ secrets.CLOUDFLARE_ONE_CLIENT_ID }}
          auth-client-secret: ${{ secrets.CLOUDFLARE_ONE_CLIENT_SECRET }}

      - run: curl --fail http://api.svc.internal.example:8080/readyz
```

## Requirements

- A Debian or Ubuntu runner, `x86_64` or `aarch64`, on a release
  [Cloudflare publishes packages for](https://pkg.cloudflareclient.com/).
  GitHub-hosted Ubuntu runners qualify.
- Passwordless `sudo`, or running as `root`.
- `systemd`, which runs the client's `warp-svc` daemon.

macOS, Windows and RPM-based distributions are not supported.

## Cloudflare setup

Once per Zero Trust organization (Cloudflare's
[headless Linux guide](https://developers.cloudflare.com/cloudflare-one/tutorials/deploy-client-headless-linux/)
covers the first two steps):

1. Create an Access service token and store its client ID and secret as
   repository or organization secrets.
2. Add a device enrollment rule with the **Service Auth** action that allows
   the token.
3. Grant the device access in your Gateway policies. Service-token devices have
   no user identity; match them with the user email
   `non_identity@<your-team>.cloudflareaccess.com`.
4. In the default `warp` mode the runner's traffic goes through Cloudflare, so
   make sure your Split Tunnel policy still lets it reach GitHub and your
   package mirrors. Alternatively, use `service-mode: proxy`.

## Usage

### Pin the client version

```yaml
- uses: bastionplatforms/setup-cloudflare-one-action@v1
  with:
    organization: my-team
    auth-client-id: ${{ secrets.CLOUDFLARE_ONE_CLIENT_ID }}
    auth-client-secret: ${{ secrets.CLOUDFLARE_ONE_CLIENT_SECRET }}
    version: 2026.6.822.0
```

`latest` installs from Cloudflare's package repository; a pinned version comes
from Cloudflare's download service.

### Install into a custom runner image

`mode: install` installs the client and stops: it needs no credentials, writes
no `mdm.xml` and registers nothing, so the image holds no organization data.
Jobs on that image then use `mode: connect`, which configures and connects the
installed client without touching `apt`, and fails if the client is missing.

```yaml
# The job that builds the image
- uses: bastionplatforms/setup-cloudflare-one-action@v1
  with:
    mode: install
    version: 2026.6.822.0

# Jobs that run on it
- uses: bastionplatforms/setup-cloudflare-one-action@v1
  with:
    mode: connect
    organization: my-team
    auth-client-id: ${{ secrets.CLOUDFLARE_ONE_CLIENT_ID }}
    auth-client-secret: ${{ secrets.CLOUDFLARE_ONE_CLIENT_SECRET }}
```

### Disconnect before the job ends

`mode: disconnect` takes the tunnel down so later steps use the runner's own
network. It needs no other inputs, and fails if the tunnel does not go down.

```yaml
- uses: bastionplatforms/setup-cloudflare-one-action@v1
  with:
    organization: my-team
    auth-client-id: ${{ secrets.CLOUDFLARE_ONE_CLIENT_ID }}
    auth-client-secret: ${{ secrets.CLOUDFLARE_ONE_CLIENT_SECRET }}

- run: curl --fail http://api.svc.internal.example:8080/readyz

- uses: bastionplatforms/setup-cloudflare-one-action@v1
  with:
    mode: disconnect

- run: ./publish.sh # outside the tunnel
```

The device stays registered until the connecting step's post step deregisters
it at the end of the job. Add `if: always()` to disconnect even when an earlier
step fails.

### Route through a virtual network

```yaml
- uses: bastionplatforms/setup-cloudflare-one-action@v1
  with:
    organization: my-team
    auth-client-id: ${{ secrets.CLOUDFLARE_ONE_CLIENT_ID }}
    auth-client-secret: ${{ secrets.CLOUDFLARE_ONE_CLIENT_SECRET }}
    virtual-network: staging-vpc
```

Takes a name or an ID. If nothing matches, the error lists the networks the
device can see.

### Use a local SOCKS proxy instead of a full tunnel

Proxy mode leaves the runner's routing untouched.

```yaml
- uses: bastionplatforms/setup-cloudflare-one-action@v1
  with:
    organization: my-team
    auth-client-id: ${{ secrets.CLOUDFLARE_ONE_CLIENT_ID }}
    auth-client-secret: ${{ secrets.CLOUDFLARE_ONE_CLIENT_SECRET }}
    service-mode: proxy
    proxy-port: 40000

- run: curl --fail --proxy socks5h://127.0.0.1:40000 http://api.svc.internal.example:8080/readyz
```

### Pin post-quantum key agreement and MASQUE

Cloudflare already defaults to MASQUE with post-quantum key agreement. Set
these only to override a device profile that says otherwise.

```yaml
- uses: bastionplatforms/setup-cloudflare-one-action@v1
  with:
    organization: my-team
    auth-client-id: ${{ secrets.CLOUDFLARE_ONE_CLIENT_ID }}
    auth-client-secret: ${{ secrets.CLOUDFLARE_ONE_CLIENT_SECRET }}
    warp-tunnel-protocol: masque
    enable-post-quantum: true
```

The `tunnel-protocol` and `post-quantum` outputs report these settings as the
connected client sees them, and the action warns if either contradicts the
input.

### Egress from your Cloudflare dedicated IPs

To call an API that allowlists source IPs from a runner whose public IP changes
every run, route that host through the tunnel: add it to the Split Tunnel
include list of the device profile the service token matches, and have
Cloudflare egress it from your dedicated egress IPs. `connected: true` means the
tunnel is up, not that a host is routed through it; check the egress IP the API
sees before relying on it.

### Set a parameter this action does not model

`additional-mdm-config` adds any MDM parameter to `mdm.xml`, including ones
newer than this action. It cannot set a parameter you also set through its
dedicated input.

```yaml
- uses: bastionplatforms/setup-cloudflare-one-action@v1
  with:
    organization: my-team
    auth-client-id: ${{ secrets.CLOUDFLARE_ONE_CLIENT_ID }}
    auth-client-secret: ${{ secrets.CLOUDFLARE_ONE_CLIENT_SECRET }}
    additional-mdm-config: |
      { "some_new_parameter": true }
```

Avoid `switch_locked`: a locked client cannot be disconnected, so
`mode: disconnect` fails and the post step cannot release its registration.

## Inputs

### Action behavior

<!-- BEGIN GENERATED: action-inputs -->

| Input                   | Default  | Description                                                                                                                                                                                                                                                                                                   |
| ----------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`                  | `all`    | What to do. all installs, configures and connects the client. install only installs it, for example into a custom runner image, and needs no credentials. connect configures and connects a client that is already installed. disconnect takes the tunnel down before the job ends, and needs no credentials. |
| `version`               | `latest` | Client version to install, for example 2026.6.822.0. Use latest to track the Cloudflare package repository. Ignored when mode is connect or disconnect.                                                                                                                                                       |
| `connect`               | `true`   | Connect the tunnel after registering. Set to false to install and configure only.                                                                                                                                                                                                                             |
| `virtual-network`       | _unset_  | Virtual network to route through once connected, given as either its name or its ID.                                                                                                                                                                                                                          |
| `registration-timeout`  | `120`    | Seconds to wait for the client to register with your Cloudflare organization.                                                                                                                                                                                                                                 |
| `connect-timeout`       | `120`    | Seconds to wait for the tunnel to reach the connected state.                                                                                                                                                                                                                                                  |
| `cleanup`               | `true`   | Disconnect, delete the device registration and remove mdm.xml when the job finishes.                                                                                                                                                                                                                          |
| `additional-mdm-config` | _unset_  | JSON object of extra MDM parameters to merge into mdm.xml, for parameters this action does not model yet.                                                                                                                                                                                                     |

<!-- END GENERATED: action-inputs -->

### Cloudflare One managed configuration

Each input maps to one key in `/var/lib/cloudflare-warp/mdm.xml`; see
Cloudflare's
[parameter reference](https://developers.cloudflare.com/cloudflare-one/team-and-resources/devices/cloudflare-one-client/deployment/mdm-deployment/parameters/).
An input left empty is omitted, so your device profile or Cloudflare's default
applies, unless the table lists a default (`onboarding` is written as `false`).
An input you set overrides the device profile. Required inputs are not needed
when `mode` is `install` or `disconnect`.

<!-- BEGIN GENERATED: mdm-parameters -->

| Input                               | `mdm.xml` key          | Type                                                          | Default | Description                                                                                                                                                                                                               |
| ----------------------------------- | ---------------------- | ------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `organization` **(required)**       | `organization`         | string                                                        | _unset_ | Cloudflare Zero Trust team name to register the device with, without the .cloudflareaccess.com suffix.                                                                                                                    |
| `auth-client-id` **(required)**     | `auth_client_id`       | string                                                        | _unset_ | Client ID of the Access service token used to enroll the device without a browser. Allow the token in a device enrollment rule whose action is `Service Auth`.                                                            |
| `auth-client-secret` **(required)** | `auth_client_secret`   | string                                                        | _unset_ | Client secret of the Access service token used to enroll the device. Always pass this from a secret. The action masks it in logs.                                                                                         |
| `enable-pmtud`                      | `enable_pmtud`         | boolean                                                       | _unset_ | Enable Path MTU Discovery on the tunnel.                                                                                                                                                                                  |
| `enable-post-quantum`               | `enable_post_quantum`  | boolean                                                       | _unset_ | Enable post-quantum key agreement on the tunnel. Requires the MASQUE tunnel protocol. Cloudflare enables it by default on MASQUE devices. Needs client 2025.5.735.1 or later on Linux.                                    |
| `environment`                       | `environment`          | `normal` \| `fedramp_high`                                    | _unset_ | Cloudflare environment the client connects to.                                                                                                                                                                            |
| `gateway-unique-id`                 | `gateway_unique_id`    | string                                                        | _unset_ | DoH subdomain of the Gateway DNS location that should receive all DNS queries.                                                                                                                                            |
| `onboarding`                        | `onboarding`           | boolean                                                       | `false` | Show the privacy policy onboarding screens. Defaults to false. Cloudflare's default is `true`; nobody at a runner can dismiss them.                                                                                       |
| `proxy-port`                        | `proxy_port`           | integer (0–65535)                                             | _unset_ | Port the local SOCKS proxy listens on when service-mode is proxy.                                                                                                                                                         |
| `service-mode`                      | `service_mode`         | `warp` \| `1dot1` \| `proxy` \| `postureonly` \| `tunnelonly` | _unset_ | Client operating mode. On a hosted runner `warp` routes runner traffic through Cloudflare; make sure your Split Tunnel policy still allows the runner to reach GitHub. Use `proxy` to leave the runner routing untouched. |
| `warp-tunnel-protocol`              | `warp_tunnel_protocol` | `masque` \| `wireguard`                                       | _unset_ | Tunnel protocol used for WARP traffic. Cloudflare defaults to `masque` (HTTP/3 over UDP 443, falling back to HTTP/2 over TCP 443). Needs client 2024.11.309.0 or later on Linux.                                          |

<!-- END GENERATED: mdm-parameters -->

## Outputs

<!-- BEGIN GENERATED: outputs -->

| Output               | Description                                                                                                                      |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `version`            | Version of the Cloudflare One client that was installed.                                                                         |
| `connected`          | Whether the tunnel reached the connected state: true or false.                                                                   |
| `virtual-network-id` | ID of the virtual network the tunnel was switched to, empty if none was requested.                                               |
| `tunnel-protocol`    | Tunnel protocol in the client's settings once connected, for example MASQUE. Empty if not reported.                              |
| `post-quantum`       | Post-quantum setting in the client's settings once connected, for example "Enabled (downgrades allowed)". Empty if not reported. |
| `mdm-config-path`    | Path of the generated mdm.xml file on the runner.                                                                                |

<!-- END GENERATED: outputs -->

## How it works

**Main step** (`mode: install` stops after installing the client;
`mode: disconnect` only takes the tunnel down)

1. Validates the inputs and masks the service token secret.
2. Writes `mdm.xml`, `root:root` mode `0600`.
3. Installs `cloudflare-warp` with `apt-get` (skipped when `mode` is
   `connect`), and starts or restarts `warp-svc` so it reads the new
   configuration.
4. Waits for the device to register from `mdm.xml`, falling back to
   `warp-cli registration new`.
5. Connects, and switches to the requested virtual network.

Every wait polls until its timeout, and failed `warp-cli` calls are retried,
since the daemon refuses commands while it is busy.

**Post step** (skip with `cleanup: false`)

1. Disconnects.
2. Removes `mdm.xml`, so the daemon cannot register again.
3. Deletes the device registration, repeating until the client reports none.

The post step runs however far the main step got, and never fails the job: a
problem is reported as a warning.

## Security

- The service token secret is masked in logs, never passed on a command line,
  and only written to the root-only `mdm.xml`.
- With `cleanup: false`, `mdm.xml` and its token stay on the runner. That is
  fine on an ephemeral hosted runner, not on a persistent self-hosted one.
- To pin the action immutably, use a commit SHA instead of `@v1`.

See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Troubleshooting

Re-run the job with debug logging enabled to see the generated configuration
(secrets redacted) and each polling attempt.

| Symptom                                         | Likely cause                                                                                 |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Timed out waiting for the device to register    | No device enrollment rule allows the service token.                                          |
| Timed out waiting for the tunnel to connect     | A device profile rejects the device, or the runner cannot reach Cloudflare.                  |
| The job hangs after connecting                  | Split Tunnel sends GitHub traffic into the tunnel. Exclude it, or use `service-mode: proxy`. |
| `apt-get update` reports a missing Release file | Cloudflare does not publish packages for the runner's release.                               |
| `sudo: a password is required`                  | The runner lacks passwordless `sudo`.                                                        |
| Private names resolve publicly                  | Your resolver policy or Local Domain Fallback does not cover the domain.                     |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © Bastion. Not affiliated with or endorsed by Cloudflare, Inc.
