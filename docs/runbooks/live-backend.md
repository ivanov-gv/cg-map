# Live backend: deploy and run

The live backend has two parts:

- **The service on Encore** (`services/backend/encore`) keeps the live state in Redis and sends it to the viewers as a
  ConnectRPC stream. It never asks ePodgorica: only the home server does.
- **The watcher at home** (`services/backend/cmd/watcher`) asks ePodgorica every 13 seconds and sends what it sees to
  the service. It only sends, so the home server needs no open port.

The service runs on Encore Cloud in the environment `staging` since 16 December 2026. The watcher is not installed on
the home server yet: it was only run by hand. What Encore's free plan allows is in
[#837](https://github.com/ivanov-gv/cg-map/issues/837).

Encore closes every stream after 5 minutes, so a viewer has to connect again. This is normal.

The format of the stream and of the reports is `packages/contracts/proto/cgmap/live/v1/live.proto`
([ADR 0056](../decisions/0056-live-data-is-a-connect-stream-kept-in-redis.md)). Redis holds one state and its version;
its data is useless after 60 seconds, so losing it costs the current bus identities once. If the version key is missing,
the next state gets a Redis-time version so already-connected viewers can see the refresh.

## Run it on your computer

`encore run` in `services/backend/encore` starts the service with its own Redis; it needs no Docker. The page is at
`http://api.localhost:4000/live`; the gateway finds the service by that host name. To send it live data, run the watcher
from `services/backend` with any secret, after `encore secret set --service live LiveReportSecret` (it reads the secret
without showing it and keeps it in `secrets.user.toml`, which Git ignores):

```sh
LIVE_REPORT_SECRET=<the local secret> go run ./cmd/watcher -service-url=http://api.localhost:4000
```

`encore run stop` stops it. `encore metrics list` shows the metrics of the local run.

`encore test` (and Encore Cloud's build) runs the tests that need no Redis. The Redis tests (`-tags realredis`) run
without the Encore CLI: `make -C services/backend/encore test` starts a temporary `redis-server`. Set `REDIS_SERVER` to
its path if it is not on `PATH`; without one the Redis tests are skipped on your computer, and in CI they use Docker.
`encore test`'s in-memory Redis lost a compare-and-set write in a test, so it cannot prove the store.

## Put the service on Encore

You need an Encore account and the [Encore CLI](https://encore.dev/docs/installation).

1. Log in, and give Encore access to the repository. It opens a browser once:

   ```sh
   cd services/backend/encore
   encore auth login
   encore platform link --attach cg-map-vzfi --github
   ```

   The app exists already: `encore.app.json` has its ID, and Encore knows that the app is in this folder.

2. Make the secret that the service and the watcher share, and give it to the service `live`. Do this before the first
   deploy: without the secret the service does not start.

   ```sh
   openssl rand -hex 32
   encore secret set LiveReportSecret --service live --env staging
   ```

3. Deploy a branch that is on GitHub (a push to `main` deploys `staging` automatically):

   ```sh
   encore deploy new --env staging --branch main --wait
   ```

   `encore test` in Encore Cloud's build runs the tests that need no Redis (`--skip-tests` is no longer needed). The
   Redis tests need the Redis and the configuration that `make -C services/backend/encore test` gives them; they run on
   GitHub for every pull request that changes the backend.

4. `encore env list` shows the address of the gateway `api`, such as `api-staging-cg-map-vzfi.encr.app`. Below it is
   `<address>`.

## Production

`production` is a second environment like `staging`, made once in Encore's dashboard (app `cg-map-vzfi`, Environments,
Create environment, hosted on Encore Cloud). It gets its own secret and its own Redis. Then steps 2 to 4 above with
`--env production`, and a watcher at home that sends to its address. Deploy `staging` first, look at it, then deploy the
same branch to `production`.

## Run the watcher at home

These steps are for Linux with systemd. The clock of the home server must be right: `timedatectl` must say
`System clock synchronized: yes`. The service refuses reports with a time more than 30 seconds off, and then there is no
live data.

1. Build the watcher and install it:

   ```sh
   cd services/backend
   go build -o /tmp/cg-map-watcher ./cmd/watcher
   sudo install -m 0755 /tmp/cg-map-watcher /usr/local/bin/cg-map-watcher
   ```

2. Create a user for it, and a file for the secret that only this user and root can read:

   ```sh
   sudo useradd --system --no-create-home cg-map-watcher
   sudo install -o cg-map-watcher -g cg-map-watcher -m 0600 /dev/null /etc/cg-map-watcher.env
   sudoedit /etc/cg-map-watcher.env
   ```

   Write one line in the file: `LIVE_REPORT_SECRET=<the secret>`.

3. Create `/etc/systemd/system/cg-map-watcher.service`:

   ```ini
   [Unit]
   Description=Sends live buses and car parks to the cg-map live backend
   Wants=network-online.target
   After=network-online.target

   [Service]
   User=cg-map-watcher
   EnvironmentFile=/etc/cg-map-watcher.env
   ExecStart=/usr/local/bin/cg-map-watcher -service-url=https://<address>
   Restart=always
   RestartSec=10

   [Install]
   WantedBy=multi-user.target
   ```

4. Start it:

   ```sh
   sudo systemctl daemon-reload
   sudo systemctl enable --now cg-map-watcher
   ```

## See that it works

Open `https://<address>/` or `https://<address>/live`. It is a simple page for tests: the buses move on the map, and the
car parks are on the map and in a list with their free spots. A new message comes about every 13 seconds.

`journalctl -u cg-map-watcher` shows when sending fails and when it works again. No lines means that it works.

Encore's dashboard shows the metrics of each environment. The home server's reports and the apps' streams are counted
apart:

| Metric                 | What it counts                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `live_reports`         | reports from the home server, by `outcome`: accepted, unauthenticated, invalid, clock_mismatch, unavailable, other |
| `live_streams_opened`  | streams the apps opened                                                                                            |
| `live_streams_refused` | streams refused because 1,000 were open                                                                            |
| `live_streams_open`    | streams open now                                                                                                   |
| `live_states_sent`     | states sent to the apps                                                                                            |

About 6,650 accepted reports a day are normal: one every 13 seconds.

## When something stops

| What stops      | What happens                                                                                                                                                                              |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The home server | After 60 seconds the buses and the free spots are gone. They come back with its next report.                                                                                              |
| Encore          | The stream closes. The watcher tries again every 13 seconds and does not keep old reports. After a restart buses keep their ids, if no more than 60 seconds pass between two bus reports. |
| ePodgorica      | After 60 seconds the buses and the free spots are gone. They come back with the next good answer.                                                                                         |

## Change the secret

1. Set `LiveReportSecret` again as above, and then run `encore deploy new --env staging --redeploy --force-redeploy`.
2. Change it in `/etc/cg-map-watcher.env` and run `sudo systemctl restart cg-map-watcher`.

Between the two steps the service refuses the reports. If that takes more than 60 seconds, the live data is gone until
the second step.
