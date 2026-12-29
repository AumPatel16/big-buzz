# The Big Buzz

A trivia game show for the living room. The board goes on the TV, phones become the buzzers, and everyone types their answers. It is a web page, so there is nothing to install.

**Play it: https://aumpatel16.github.io/big-buzz/**

## Game night

1. Open the address above on a computer and put that window on the TV. In Chrome, open the three-dot menu, then Cast, Save, and Share, then **Cast**. AirPlay or an HDMI cable works too.
2. Click **Turn on sound and go full screen**.
3. Everyone scans the code on the TV. Phones can be on any Wi-Fi or on cellular.
4. The first phone to join is the host. The host taps **Pick categories**, chooses 5 of the 32, and starts.

**Keep the TV page open while you play.** The game runs in that page. It is saved in that browser as you go, so if the page closes, open the same address on the same computer and it carries on. That browser also remembers which clues you have seen, so new ones come first.

## How it plays

- **Teams:** up to 4 teams with 1 to 3 phones each, or up to 8 players on their own.
- **Clues:** a voice reads the clue, then every buzzer lights at the same moment. The fastest thumb answers. A miss lets the others steal.
- **Fair buzzing:** each phone times its own tap, so slow internet does not cost you the buzz. Tapping before the light locks your team out for a second or more.
- **Answers:** you type them. Small spelling mistakes are fine.
- **Double Down:** one hidden clue per board lets a team bet its points on a much harder question.
- **Final round:** everyone bets and answers one last clue.
- **Host controls:** pause, skip, fix scores, show the QR code again, or restart with new categories.

## If something goes wrong

- **A phone dies or someone leaves:** the host taps **Host**, then **Show QR code on TV**, or press **Q** on the TV computer. The same phone goes straight back to its team, and a different phone can pick the team.
- **"Reconnecting" on a phone:** it retries by itself. Check that the TV page is still open.
- **"No connection" on the TV:** the TV computer is offline, or both relays are down. It retries by itself.
- **iPhones going dark mid-game:** set Auto-Lock to 5 minutes.

## Add your own questions

Edit `questions.txt`. The format is explained at the top of the file. Then run `python3 stamp.py` and upload the changed files.

## How phones reach the TV

A web page cannot talk to phones by itself, so messages travel through two free public relays (broker.emqx.io and broker.hivemq.com), both at once in case one is down. They are encrypted with a key made from the game code, so the relays cannot read them. Anyone with the code can join, just like anyone who can see the TV. The relays are run by other companies and come without a guarantee.

## Play at home without the internet

Download this folder to a Mac and double-click **Play at Home.command**, or run `python3 play.py --open`. Everyone must be on the same Wi-Fi. This is also the backup if both relays are ever down. If macOS asks whether to allow incoming connections, choose **Allow**.

## For tinkering

- `questions.txt`: the clues. `bank.js`: reads them, picks them and judges typed answers
- `game.js`: the rules. `host.js`: runs the game in the TV page
- `net.js`: carries messages between the TV and phones. `dial.js`: the phone's side of it
- `python3 stamp.py`: run it after any change, so browsers fetch the new version
- `python3 tests/test_engine.py`: checks the rules
- `python3 tests/parity.py`: plays random games in these rules and in the original Python version, and compares every step
- `python3 tests/table.py`: plays with a real TV page and six phone pages. Needs a Mac with Google Chrome
