# @app/relay-node: the relay on Node

The same relay as `apps/relay` (Cloudflare), on Node with `ws`, for a home server: the
failover relay and the self-host option. Same rules (`@core/relay-core`), same HTTP
answers, same close codes; the shared contract suite runs against both.

Stores nothing: a room exists in memory only while it has a socket, and nothing is written to
disk. The only log lines are "relay listening on port N", "relay stopped" and, when
`TRUST_PROXY_HEADER` is set, a refused connection without that header (below).

## Run

```sh
# node src/main.ts, port 8788; the development site's origins:
cd apps/relay-node && ALLOWED_ORIGINS=http://localhost:5200,http://localhost:5201,http://localhost:5203 bun run start
cd apps/relay-node && bun run test
# the same relay in a container (infra/selfhost/compose.yaml), on 127.0.0.1:8788:
cd infra/selfhost && ALLOWED_ORIGINS=https://<your-site> docker compose up -d --build
```

| Variable | Default | Meaning |
|---|---|---|
| `ALLOWED_ORIGINS` | none: required | exact origins, comma-separated (`https://openleaf.seba.zip`); `*` allows any |
| `PORT` | `8788` | listening port, a whole number from 1 to 65535 |
| `HOST` | `0.0.0.0` | listening address |
| `TRUST_PROXY_HEADER` | none | header holding the client address when a proxy sits in front: `cf-connecting-ip` or `x-forwarded-for` (last entry). A connection without it is refused |
| `HEARTBEAT_MS` | `30000` | the relay pings every socket this often (at least 1000) and drops one that missed the last ping |

The settings are read once at start (`src/env.ts`). A missing `ALLOWED_ORIGINS`, a variable
that is set but empty, or a wrong value stops the relay before it listens: it prints one line
such as `RelayEnvError: PORT must be a whole number from 1 to 65535, got "abc"` on stderr and
exits with status 1. Nothing is put in place of a wrong value. Each `ALLOWED_ORIGINS` entry
must be what a browser sends in `Origin`: scheme, host and port only, lower case, no path and
no trailing slash (`https://openleaf.seba.zip`, not `https://openleaf.seba.zip/`). A variable
left unset gets the default in the table; to turn `TRUST_PROXY_HEADER` off, leave it unset.

When a cap (32 sockets in a room, 8 from one address) is about to refuse someone, the relay
first pings the members of the room, whatever the heartbeat: a member that gives no answer within
5 s vanished without a close, is dropped, and its place is free. The newcomer's upgrade waits for
that, so a refusal comes as soon as every member answered.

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

The tunnel sets `CF-Connecting-IP`, the compose default for `TRUST_PROXY_HEADER`. Compose
refuses to start without `ALLOWED_ORIGINS`.

When `TRUST_PROXY_HEADER` is set and a connection arrives without that header, or with an empty
one (a proxy that does not send it, or a client that reaches the port directly), the relay refuses
it: HTTP 400 at the upgrade, with a body that names the header. A browser cannot read that answer;
the page shows the relay as unreachable and keeps trying. The relay says so on stderr, once a
minute at most, without the room or the address. `/health` answers without the header, so a health
check can ask the port directly. A relay that clients reach with no proxy leaves the variable unset.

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
