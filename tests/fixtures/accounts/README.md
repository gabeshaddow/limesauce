# Account read fixtures

Recorded shapes for `tests/accounts-platforms.test.cjs`.

The shape is the real public page of December 2026, cut down to the fields the reader uses. Names, ids, pictures and
numbers are made up:

- `youtube-channel-page.html` (the channel header and metadata, plus one of the other channels the page lists, which the reader must ignore)
- `tiktok-profile-page.html`
- `bluesky-profile.json` (public.api.bsky.app)
- `instagram-signin-page.html` (instagram.com/natgeo answered with its sign-in page: the head tags that came back)

Written from each platform's public API reference, with made-up example values. No key was used and no
request was sent for these, so the key readers are unit tested only:

- `instagram-profile-page.html` (the public page shape when Instagram does serve it)
- `youtube-api-channels.json`, `instagram-api-me.json`, `x-api-user.json`, `threads-api-me.json`,
  `threads-api-insights.json`, `facebook-api-page.json`, `linkedin-api-network-size.json`, `pinterest-api-user-account.json`
