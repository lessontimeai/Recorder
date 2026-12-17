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

```
# /etc/systemd/system/recorderpro-license.service
[Service]
WorkingDirectory=/opt/recorderpro-license
Environment=STRIPE_SECRET_KEY=rk_live_...
ExecStart=/usr/bin/node server.js
Restart=always
User=www-data

[Install]
WantedBy=multi-user.target
```

```
# inside the lessontime.ai server block
location = /api/license {
    proxy_pass http://127.0.0.1:8787/license;
}
```

Then `systemctl enable --now recorderpro-license` and `nginx -s reload`.

Check: `curl -i 'https://lessontime.ai/api/license?session_id=cs_live_<a real paid session>'` returns 200 with a key;
an invalid ID returns 400.

## Test

`npm test`
