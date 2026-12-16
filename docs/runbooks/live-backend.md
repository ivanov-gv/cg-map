# Live backend: deploy and run

The live backend has two parts:

- **The service on Encore** (`services/backend/encore`) keeps the live state in Postgres and streams it to the viewers.
- **The watcher at home** (`services/backend/cmd/watcher`) asks ePodgorica every 13 seconds and sends what it sees to
  the service. It only sends, so the home server needs no open port.

**Nobody has deployed this yet.** The service and its database are tested only on a local machine. The Encore steps
below come from Encore's documentation. Encore's free limits are tested in
[#837](https://github.com/ivanov-gv/cg-map/issues/837). Correct this page after the first deploy.

## Put the service on Encore

You need an Encore account and the [Encore CLI](https://encore.dev/docs/installation).

1. Log in and create the app:

   ```sh
   cd services/backend/encore
   encore auth login
   encore platform link --github
   ```

   `link` writes the app's ID to `encore.app.json`. Commit this change through a pull request. The app is not in the
   root of the repository, so open the app in the Encore dashboard, go to **Settings** > **General**, and set **Root
   Directory** to `services/backend/encore`.

2. Make a secret, and keep it for the watcher:

   ```sh
   openssl rand -hex 32
   ```

   Save it in the Encore dashboard as the app secret `LiveReportSecret`. Do this before the first deploy: without the
   secret the service does not start.

3. Deploy. Take the name of the environment from the dashboard:

   ```sh
   encore deploy new --env <environment> --branch main --wait
   ```

4. Find the address of the gateway `api` in the dashboard. Below it is `<address>`.

## Run the watcher at home

These steps are for Linux with systemd. The clock of the home server must be right: `timedatectl` must say
`System clock synchronized: yes`. The service refuses reports with a time more than 30 seconds off, and then asks
ePodgorica itself.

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

| What stops      | What happens                                                                                                                     |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| The home server | After 30 seconds the service asks ePodgorica itself, every 13 seconds. It stops when the home server is back.                    |
| Encore          | The stream closes. The watcher tries again every 13 seconds and does not keep old reports. After a restart buses keep their ids. |
| ePodgorica      | After 60 seconds the buses and the free spots are gone. They come back with the next good answer.                                |

When the home server reports but cannot reach ePodgorica itself, the service does not take over: it takes over only when
the home server is silent.

## Change the secret

1. Change `LiveReportSecret` in the Encore dashboard and deploy again:
   `encore deploy new --env <environment> --redeploy`.
2. Change it in `/etc/cg-map-watcher.env` and run `sudo systemctl restart cg-map-watcher`.

Between the two steps the service refuses the reports and asks ePodgorica itself, so viewers notice little.
