# adblock-dns

Private DNS over HTTPS with blocklists on Cloudflare Workers, with a dashboard. A fork of [alexalghisi/adblock-dns](https://github.com/alexalghisi/adblock-dns), maintained independently.

- **Devices:** each has an address of its own, `/dns-query/<key>` with six letters and digits, and an Apple configuration profile. The Worker stores only the hash of a key and answers nobody else.
- **Blocklists:** HaGeZi Multi PRO and OISD big by default, more in [`catalog.json`](src/catalog.json). The cron trigger downloads the enabled lists, sorts them and stores them in KV. A running Worker keeps them in memory, about 9 MB for the two.
- **Blocking:** a listed domain with all its subdomains, and names that redirect to one (CNAME cloaking). The allowlist wins over everything.
- **Connection:** the dashboard shows whether the browser uses the resolver, and as which device. It looks up a random name under `adblock-dns.test` and asks the Worker who did that.
- **Logs and analytics:** every query is written to [Workers Analytics Engine](https://developers.cloudflare.com/analytics/analytics-engine/) with device, domain and verdict, never with the key. Cloudflare keeps it for three months. The dashboard reads it with SQL through a binding, so there is no database and no API token.

What differs from upstream: keys for devices, OISD, lists built by the Worker instead of GitHub Pages, CNAME cloaking, and a dashboard with [Basecoat](https://basecoatui.com).

## Bindings

| Name            | Type                                   |                                       |
| --------------- | -------------------------------------- | ------------------------------------- |
| `STORE`         | KV namespace                           | Lists, settings and devices           |
| `ACCESS_AUD`    | Text                                   | Audience of the Access application    |
| `ACCESS_ISSUER` | Text                                   | `https://<team>.cloudflareaccess.com` |
| `ASSETS`        | Assets                                 | Dashboard                             |
| `QUERIES`       | Analytics Engine dataset `adblock_dns` | Log of the queries                    |
| `ANALYTICS`     | Analytics SQL                          | Reads the log                         |

Add a daily cron trigger, and keep invocation logs off: the path of a query contains the key of the device.

## Login

[Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/) does the OIDC login for the dashboard. The Worker verifies its token and has no password of its own. It needs a self-hosted application for the hostname with the policy of the people who may sign in. Its audience is `ACCESS_AUD`.

Devices cannot sign in, their key is in the address. Make `/dns-query/*` and `/apple.mobileconfig` public with [path overrides](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/#make-specific-paths-public).

## Development

```sh
mise run check
bunx cf dev     # without login
mise run deploy # working copy to dns.janw.eu, without a release
```

The next release replaces what `mise run deploy` put live.

Merges to `main` are built and released by [sphr2k/ci](https://github.com/sphr2k/ci).
