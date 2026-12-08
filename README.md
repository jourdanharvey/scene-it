# Brooke's Scene It

Player page for the Brooke's Scene It card game. Each card's QR code opens
`https://<this-site>/?c=042`. The page tells Spotify to play that card's song on
the phone and never shows the title.

## Setup

1. Create a Spotify developer app (Web API) and add this site's address,
   exactly as GitHub Pages shows it, under Redirect URIs.
2. Paste the app's Client ID into `player.js`.
3. Add each player's Spotify email under the app's User Management.
4. `cards.json` maps each card number to a song and artist. The page looks the
   song up on Spotify when the card is scanned. If a lookup picks the wrong
   version, replace that entry with the exact track link, e.g.
   `"004": "https://open.spotify.com/track/..."`.
