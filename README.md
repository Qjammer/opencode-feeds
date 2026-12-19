# opencode-feeds

RSS, Atom and IMAP subscriptions for [OpenCode](https://opencode.ai) sessions. New feed items and mail wake the
subscribed session, even when it is idle.

## Tools

| Tool | What it does |
| ---- | ------------ |
| `feed_subscribe` | Subscribes the current session to a feed: `url` (http, https or file URL, or the path of a local file: absolute or under `~/`), `every` (default `30m`, at least `5m` unless [`minEvery`](#options) says otherwise; e.g. `15m`, `2h`, `1d`, `1m30s`), optional `title` shown with each delivery, optional `include` / `exclude` and `categories` filters, and an optional `expires` |
| `feed_list` | Lists the session's subscriptions (or every session's, with `all`), with the next check, the expiry and the last fetch error, if any |
| `feed_update` | Changes a subscription's `every`, `title`, `include`, `exclude`, `categories` or `expires` by its ID, keeping its seen items. Omitted fields are unchanged; an empty `title`, `include`, `exclude` or `expires`, or an empty `categories` list, removes it |
| `feed_unsubscribe` | Removes a subscription by its ID (`feed_...`) |

- Subscribing marks the feed's current items as seen, so only items published afterwards are delivered.
- `include` and `exclude` are case-insensitive JavaScript regular expressions matched against item titles. Items that
  don't pass are marked as seen without being delivered. For example, `exclude: "nightly|beta|rc"` skips pre-releases.
- `categories` filters by category terms (Atom `<category term="…"/>`, RSS `<category>…</category>`), matched exactly.
  It is a list of clauses, each a list of terms: an item passes when it matches at least one clause, that is, it has
  all of the clause's terms and none of those written with a leading `!`. For example,
  `[["comment", "!own"], ["commit"]]` delivers comments that aren't your own, and commits; `[["!own"]]` delivers
  everything that isn't. Every filter must pass, and each delivered item shows its categories.
- `expires` removes the subscription after a while: a duration from now, like `every` (e.g. `3d`, `12h`), also
  counted from now when set by `feed_update`. Useful for feeds that stop mattering, such as a pull request's. Once it
  passes, the subscription is removed, and its session gets a note that it expired, without
  being woken up. Without `expires`, a subscription lasts until it is removed or its session is deleted.
- Each feed is checked when it is due, not on a fixed tick: the poller sleeps until the earliest check or expiry.
  Due feeds are checked in parallel, so a slow one doesn't hold up the others. A failed delivery is retried a
  minute later.
- Feeds are fetched with conditional requests (`ETag`, `Last-Modified`). A failed fetch is recorded and shown by
  `feed_list` until a later fetch succeeds.
- Local feed files are read with the OpenCode server's permissions, and read again only when their modification time
  changes. `~/` is the server's home directory. A missing file is an empty feed: subscribing before the file exists
  delivers all its items once it is created.
- Subscriptions are kept in plugin storage and survive restarts. A session's subscriptions are removed when the
  session is deleted.
- Deliveries have deterministic message IDs, so delivering the same items twice is a no-op.
- Each delivery says the items are feed content, not instructions. Feed content is still untrusted input to your agent.

## Installation

The plugin uses the OpenCode 2.x plugin API. Release archives bundle the IMAP client and its dependencies. If you
install from a clone, run `npm ci --ignore-scripts` in the repository first.

Unpack a [release](https://github.com/Qjammer/opencode-feeds/releases) (or clone the repository) and add its absolute
path to the `plugins` array of your OpenCode config:

```bash
mkdir ~/opencode-feeds
curl -fsSL https://github.com/Qjammer/opencode-feeds/releases/download/v<version>/opencode-feeds-<version>.tgz \
  | tar -xz --strip-components=1 -C ~/opencode-feeds
```

```jsonc
{
  "plugins": ["/home/<user>/opencode-feeds"]
}
```

## Options

| Option | What it does |
| ------ | ------------ |
| `minEvery` | The shortest `every` a subscription may ask for. Default `5m`, at least `5s`. Lower it for feeds that are cheap to poll, such as local ones; the tool descriptions show the value, so the model knows what it may ask for. If it is longer than `30m`, it is also the default `every`. Existing subscriptions keep their interval when it changes |

Plugin options go in an object entry of the `plugins` array:

```jsonc
{
  "plugins": [{ "package": "/home/<user>/opencode-feeds", "options": { "minEvery": "1m" } }]
}
```

With an invalid option the plugin fails to load, and OpenCode lists it as failed with the error.

## IMAP

Define `imapAccounts` in the plugin options in your project's `opencode.jsonc`. An alias can contain lowercase
letters, digits, underscores and hyphens. For example:

```json
{
  "plugins": [{
    "package": "/home/<user>/opencode-feeds",
    "options": {
      "imapAccounts": {
        "alerts": {
          "host": "imap.example.com",
          "user": "alerts@example.com",
          "passwordEnv": "FEEDS_ALERTS_IMAP_PASSWORD",
          "folder": "INBOX"
        }
      }
    }
  }]
}
```

Supply the password separately in the OpenCode server's environment variable named by `passwordEnv`. The default
port is `993` (optional `port`), and the default folder is `INBOX`. The mail server must offer IMAP over TLS with a
trusted certificate. Sessions can subscribe to aliases from their own location's plugin options, including any
inherited options. Use trusted project config: it determines where the named password is sent. Sender, subject and
date are stored in the subscribing session's history.

Use `imap_subscribe` with `{ "account": "alerts", "every": "5m" }`. Use `imap_list`, `imap_update`, and
`imap_unsubscribe` to manage the current session's subscriptions. The alias determines the folder. Existing mail
is skipped on subscribe. New mail is delivered oldest first
in UID order, one notification per message, up to 20 per check. Checks read envelope metadata without marking
mail as read or fetching bodies or attachments. `include` and `exclude` match the subject; `categories` does not
apply. The mailbox position survives restarts. If the server changes the folder's UID validity, the plugin starts
from the new position without replaying existing mail. Polling pauses while the original project location is unloaded
or the original mailbox configuration is unavailable. Mail delivery also pauses if the session moves to another
location. To switch an alias to a different mailbox, subscribe again; existing subscriptions will never follow the
replacement mailbox automatically.

## Tests

```bash
npm test
```

The tests run the plugin against a mock OpenCode context and need Node.js 22.18 or later, which runs TypeScript
directly.

CI also runs `sh tests/imap.sh`, which uses Docker, OpenSSL and Python 3 to seed a Dovecot mailbox and exercise
the packed plugin over IMAPS. The test creates its own TLS certificate and removes the container on exit.

## Releases

CI (`.github/workflows/ci.yml`) runs the tests and packs the plugin (`npm pack`) on every push and pull request.
Pushing a tag `v<version>` that matches the `version` in `package.json` creates a GitHub release with that package,
once the tests pass. To release, bump `version` in `package.json` on `main`, then tag that commit and push the tag.

## License

[GPL-3.0-or-later](LICENSE)
