# @app/relay-node: the relay on Node

The same relay as `apps/relay` (Cloudflare), on Node with `ws`, for a home server: the
failover relay and the self-host option. Same rules (`@core/relay-core`), same HTTP
answers, same close codes; the shared contract suite runs against both.

Stores nothing: a room exists in memory only while it has a socket, nothing is written to
disk, and the only log lines are "relay listening on port N" and "relay stopped".

## Run

```sh
cd apps/relay-node && bun run start      # node src/main.ts, port 8788
cd apps/relay-node && bun run test
```

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8788` | listening port |
| `HOST` | `0.0.0.0` | listening address |
| `ALLOWED_ORIGINS` | `http://localhost:5200,http://localhost:5201,http://localhost:5203` | exact origins, comma-separated; `*` allows any |
| `TRUST_PROXY_HEADER` | none | header holding the client address when a proxy sits in front: `cf-connecting-ip` or `x-forwarded-for` (last entry) |
| `HEARTBEAT_MS` | `30000` | the relay pings every socket this often and drops one that missed the last ping |

## Behind a tunnel or reverse proxy

Written, not run against any outside service. Browsers need `wss://` from an https site,
so the relay is published through something that terminates TLS. Two rules for any of them:

1. Set `TRUST_PROXY_HEADER`, or every client shares the proxy's address and the room is
   capped at 8 sockets (the per-address limit). Only set it when the proxy overwrites that
   header, or a client could pick its own address.
2. Turn off the proxy's access log, or at least the request path: the path holds the room id.

**Cloudflare Tunnel** (no open port at home). `infra/selfhost/compose.yaml` runs `cloudflared`
next to the relay:

```sh
# Create a tunnel in the Cloudflare dashboard (Zero Trust, Networks, Tunnels), add a public
# hostname such as relay.example.com with service http://relay:8788, copy its token.
cd infra/selfhost
ALLOWED_ORIGINS=https://<your-site> TUNNEL_TOKEN=<token> docker compose --profile tunnel up -d --build
curl https://relay.example.com/health          # expect: ok
```

The tunnel sets `CF-Connecting-IP`, the compose default for `TRUST_PROXY_HEADER`.

**Caddy** (own domain, ports 80 and 443 forwarded). Caddy writes no access log unless told to
and proxies WebSockets as is:

```
relay.example.com {
	reverse_proxy 127.0.0.1:8788
}
```

with `TRUST_PROXY_HEADER=x-forwarded-for` (Caddy sets it).

**nginx**:

```nginx
server {
    listen 443 ssl;
    server_name relay.example.com;
    access_log off;
    location / {
        proxy_pass http://127.0.0.1:8788;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_read_timeout 1h;
    }
}
```

`proxy_set_header X-Forwarded-For $remote_addr` replaces whatever the client sent.
