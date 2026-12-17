# RecorderPro license server

Issues a signed license key for a paid RecorderPro checkout. The thanks page at
`https://lessontime.ai/thanks/?session_id=cs_...` calls `GET /api/license?session_id=cs_...`.
The server asks Stripe whether that Checkout Session is complete, paid and came from the
RecorderPro Payment Link, and if so returns `{ "key": "RP1...." }`. The extension
verifies the key offline with the public key built into `recorder/recorder.js`.

No dependencies. Node 18 or later.

## Files

- `server.js`: HTTP server (`GET /license`)
- `license.js`: Stripe check and key signing
- `keygen.js`: creates `private-key.pem` once and prints the public key for the extension
- `private-key.pem`: the signing key. Not in git. Back it up somewhere safe.
  If it is lost, new keys can't be issued for the current extension.
  If it leaks, anyone can make keys. Either way, generate a new key and ship an extension update.

## Configuration

| Variable | Default | |
|---|---|---|
| `STRIPE_SECRET_KEY` | required | A restricted key with only **Checkout Sessions: Read** |
| `STRIPE_PAYMENT_LINK` | `plink_1QblbhEwBNmXzJjlRMVJFEpS` | Only checkouts from this link get keys |
| `LICENSE_PRIVATE_KEY_FILE` | `./private-key.pem` | |
| `PORT` / `HOST` | `8787` / `127.0.0.1` | |
| `ALLOWED_ORIGIN` | unset | Only needed if the API is on another domain than the thanks page |

## Deploy behind nginx

Node 18 or later on the server. Run the service as its own user, with the Stripe key in a root-only file.

```
# copy files (from this folder)
scp server.js license.js package.json private-key.pem you@server:/tmp/

# on the server
sudo useradd --system --no-create-home --shell /usr/sbin/nologin recorderpro
sudo mkdir -p /opt/recorderpro-license
sudo mv /tmp/server.js /tmp/license.js /tmp/package.json /tmp/private-key.pem /opt/recorderpro-license/
sudo chown -R root:root /opt/recorderpro-license
sudo chown recorderpro /opt/recorderpro-license/private-key.pem
sudo chmod 400 /opt/recorderpro-license/private-key.pem
sudo install -m 600 /dev/null /etc/recorderpro-license.env   # then add: STRIPE_SECRET_KEY=rk_live_...
```

```
# /etc/systemd/system/recorderpro-license.service
[Unit]
Description=RecorderPro license server
After=network-online.target

[Service]
User=recorderpro
WorkingDirectory=/opt/recorderpro-license
EnvironmentFile=/etc/recorderpro-license.env
ExecStart=/usr/bin/env node server.js
Restart=always

[Install]
WantedBy=multi-user.target
```

`sudo systemctl daemon-reload && sudo systemctl enable --now recorderpro-license`

```
# in the lessontime.ai server block that listens on 443
location = /api/license {
    proxy_pass http://127.0.0.1:8787/license;
}
```

`sudo nginx -t && sudo systemctl reload nginx`

Check:
- `curl -i 'http://127.0.0.1:8787/license?session_id=bad'` and `curl -i 'https://lessontime.ai/api/license?session_id=bad'` return 400.
- `curl -s 'https://lessontime.ai/api/license?session_id=cs_live_<a real paid session>'` returns `{"key":"RP1...."}`.
- A 502 means Stripe refused the call: `sudo journalctl -u recorderpro-license -n 50`.

## Test

`npm test`
