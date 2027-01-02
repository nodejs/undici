# Connection reuse with cloud load balancers

<!--type=misc-->

A load balancer can close a connection after a certain number of requests,
when it reaches a certain age, or when it goes idle. These limits are separate
from the number of HTTP/2 streams that can be open at once.

## Client-facing connection limits

| Load balancer | HTTP/1.1 lifetime request count | HTTP/2 lifetime request count | Age-based retirement |
| --- | --- | --- | --- |
| AWS Application Load Balancer | No published count cap. | [10,000 requests][aws-goaway]. AWS documents a `GOAWAY` followed by a TCP FIN when this count is exceeded. | [1 hour by default][aws-keepalive], configurable from 60 seconds to 7 days. After expiry, the load balancer accepts one more request and signals retirement with `Connection: close` for HTTP/1.1 or `GOAWAY` for HTTP/2. |
| Google Cloud global external and classic Application Load Balancers | No published count cap. | No published count cap. | Google gives [60 minutes][gcp-connections] as an example maximum age for active client connections. The frontend signals retirement with `Connection: close` for HTTP/1.1 or `GOAWAY` for HTTP/2. |
| Google Cloud regional external Application Load Balancer | No published count cap. | No published count cap. | Google documents a [client idle timeout][gcp-idle], not a maximum age for active connections. |

A missing published cap is not a guarantee that a connection will stay open.
The frontend and backend connections are separate:

- AWS allows [128 concurrent HTTP/2 requests][aws-listeners] on a single
  frontend connection. That is not the lifetime request count.
- Google documents a ceiling of [100 concurrent HTTP/2 streams][gcp-streams]
  from the load balancer to a VM backend. On supported backend services,
  [`circuitBreakers.maxRequestsPerConnection`][gcp-backend-cap] can also limit the
  lifetime request count on that leg for HTTP/1.1 and HTTP/2. That setting
  defaults to no cap and does not limit frontend connections.

## When to rotate connections in Undici

[`maxRequestsPerClient`](../api/Client.md#new-clienturl-options) is disabled by
default. For a busy origin where you want Undici to retire connections before
the load balancer does, set a positive per-connection request cap. For example,
`maxRequestsPerClient: 2000` is below AWS's HTTP/2 threshold and within Google's
[recommended client rotation range of 1,000 to 2,000 requests][gcp-recommendation].
This is a starting point for tuning, not a Google-enforced limit. Check that the
Undici version you deploy supports this option over HTTP/2; older versions
only enforced it over HTTP/1.1.

Use count-based rotation to stay below a request cap. Add age-based rotation
only if you also want a regularly used connection to refresh before it reaches
that count, for example to pick up routing changes. Google suggests
[10 to 20 minutes][gcp-recommendation] as an example client-side lifetime.
[`Pool`'s `clientTtl`](../api/Pool.md#new-poolurl-options) can rotate pooled
clients by connection age when the pool looks for a dispatcher. It is not a
hard deadline that interrupts active requests. `keepAliveTimeout` only applies
while a connection is idle, so it does not cap the age of a busy connection.

[aws-goaway]: https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-troubleshooting.html#response-code-000
[aws-keepalive]: https://docs.aws.amazon.com/elasticloadbalancing/latest/application/edit-load-balancer-attributes.html#http-client-keep-alive-duration
[aws-listeners]: https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-listeners.html#listener-configuration
[gcp-connections]: https://docs.cloud.google.com/load-balancing/docs/https/request-distribution#global-classic-connections
[gcp-idle]: https://docs.cloud.google.com/load-balancing/docs/https/request-distribution#http-keepalive-timeout
[gcp-streams]: https://docs.cloud.google.com/load-balancing/docs/https#max-concurrent-streams
[gcp-backend-cap]: https://docs.cloud.google.com/compute/docs/reference/rest/v1/backendServices#BackendService.FIELDS.inlinedField_76
[gcp-recommendation]: https://docs.cloud.google.com/load-balancing/docs/https/http-load-balancing-best-practices#recommended_connection_duration
