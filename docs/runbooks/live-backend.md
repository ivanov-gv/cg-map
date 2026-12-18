# Live backend: deploy and run

The live backend has two parts:

- **The service on Encore** (`services/backend/encore`) keeps the live state in Postgres and streams it to the viewers.
  It never asks ePodgorica: only the home server does.
- **The watcher at home** (`services/backend/cmd/watcher`) asks ePodgorica every 13 seconds and sends what it sees to
  the service. It only sends, so the home server needs no open port.

The service runs on Encore Cloud in the environment `staging` since 16 December 2026. The watcher is not installed on
the home server yet: it was only run by hand. What Encore's free plan allows is in
[#837](https://github.com/ivanov-gv/cg-map/issues/837).

Encore closes every stream after 5 minutes, so a viewer has to connect again. This is normal.

The database is in use now: change it with a new file in `services/backend/encore/live/migrations`, and never edit an
old one, because Encore does not run it again.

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

3. Deploy a branch that is on GitHub:

   ```sh
   encore deploy new --env staging --branch main --skip-tests --wait
   ```

   `--skip-tests` is needed: the tests need the Postgres and the configuration that
   `make -C services/backend/encore test` gives them. They run on GitHub for every pull request that changes the
   backend.

4. `encore env list` shows the address of the gateway `api`, such as `api-staging-cg-map-vzfi.encr.app`. Below it is
   `<address>`.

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

Run this in the console of a browser. A message comes at once, and then about every 13 seconds:

```js
new WebSocket('wss://<address>/api/v1/live').onmessage = event => console.log(JSON.parse(event.data))
```

`journalctl -u cg-map-watcher` shows when sending fails and when it works again. No lines means that it works.

## When something stops

| What stops      | What happens                                                                                                                                                                              |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The home server | After 60 seconds the buses and the free spots are gone. They come back with its next report.                                                                                              |
| Encore          | The stream closes. The watcher tries again every 13 seconds and does not keep old reports. After a restart buses keep their ids, if no more than 60 seconds pass between two bus reports. |
| ePodgorica      | After 60 seconds the buses and the free spots are gone. They come back with the next good answer.                                                                                         |

## Change the secret

1. Set `LiveReportSecret` again as above, and then run
   `encore deploy new --env staging --redeploy --force-redeploy --skip-tests`.
2. Change it in `/etc/cg-map-watcher.env` and run `sudo systemctl restart cg-map-watcher`.

Between the two steps the service refuses the reports. If that takes more than 60 seconds, the live data is gone until
the second step.
