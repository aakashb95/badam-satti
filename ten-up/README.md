# Ten Up

A real-time card game for 1 to 4 people: everyone plays at once onto shared
number piles. Computer players fill empty seats, so one person can play
alone against up to three of them. It is a separate game next to Badam
Satti, King's Corner and Kitchen Clash, with its own server, client,
Socket.io path (`/ten-up/socket.io`) and tests. The name, cards and look are
original to this repository.

## Rules

- Each player has their own 40 cards: 1 to 10 in red, blue, green and
  yellow. Each colour also has its own shape (● ■ ▲ ◆).
- Each round deals a stack of 10 (top card face up), a row of face-up cards
  (3 for everyone), and the rest as a face-down hand.
- There are no turns. A 1 starts a new pile in the middle. A pile takes the
  next number of its colour, from anyone, until it reaches 10 and closes.
- The top of your stack, any row card, and the top turned hand card can be
  played. A played row card is replaced by the top of your stack.
- Deal turns over 3 hand cards at a time. When the hand runs out, the same
  press takes the turned cards back with the first one moved to the bottom
  and deals again, so each pass turns up different cards.
- When nobody has played for 10 s, every hand is shuffled.
- The first player to empty their stack ends the round. Each player scores
  +1 for each card they played and −2 for each card left in their stack.
  Totals add up across rounds; the host starts the next round.

## Screens

- Home: Play (Easy or Hard, then you and 1 to 3 computer players, starting at once), With
  friends, Join. An invite link `/ten-up/r/CODE` opens Join with the code.
- The lobby shows the code and seats. The host adds or removes computer
  players there and between rounds, up to 4 seats, and sets them to Easy or Hard.
- The table never scrolls, and everything a player watches is in the bottom
  half. The piles sit in four columns by colour and fill from the bottom, next
  to your cards. Your side is a grid of three columns of equal cards: your
  row of 3, and under it your stack, the playable hand card (always in the
  same place, with the two cards dealt before it showing above it) and a
  card-sized Deal button in the right corner. One tap
  on a card sends it to the pile it fits; a card that fits nowhere shakes and
  is not sent. There are no counts on the table and no hint of what to play.
- Card sizes come from the screen, and labels from the text size, so a
  320 px phone at 200% text still fits a four-player table.

## Fair timing under lag

Two players can reach for the same pile at once. The phone measures how long
after it painted that pile's top card the tap came, so network lag is left
out, and the server checks that number against its own clock (the time since
it sent that pile, minus the slowest recent round trip to that phone, minus
50 ms). The first valid card for a pile opens a short window (that slowest
round trip, 30 to 300 ms) for other cards for the same pile; the lowest
checked time wins, and within 20 ms the earlier arrival wins. Beaten cards
stay where they were. A 1 never contends, since it starts its own pile. See
`checkedReaction` and `settle` in `server/game.js`.

## Computer players

Robo, Bolt and Chip make one move every 0.6 to 1.1 s on Hard (the default)
or 1.4 to 2.4 s on Easy, through the same rules as people: the first card
that fits (stack, then row, then hand), otherwise
they turn over their hand.

## Connection loss

A dropped player does not pause other people. Their seat and cards wait 60 s
during a round (10 minutes in the lobby or results; a round that ends while
they are away gives them the results screen's 10 minutes), and they rejoin
with their per-seat session token. After that, or after Leave, they leave the
game; their cards already in the middle stay there. When every person dealt
in to the round is away, the table holds still: computer players wait and
the stuck-table shuffle waits, so a solo player who locks their phone returns
to the same round. A round ends when fewer than two players, or no person, is
left in it. A phone sits at one table: creating, joining or returning to
another room leaves the old one. Taps are never queued while offline. The
room closes when no person is left.

## Development

```bash
npm install
npm --prefix server install
npm --prefix client install
npm run dev        # server on :5300, Vite on :5301
npm test           # server (node --test) and client (vitest)
npm run build      # client/dist, served by the server at /ten-up/
```
