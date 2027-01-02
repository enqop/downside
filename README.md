# Downside

Tic-tac-toe where you choose which side is down.

**[Play it in your browser](https://enqop.github.io/downside/)**

![A tic-tac-toe position with no winning square. An X drops in from the right, every mark slides left, and three X’s line up on the diagonal.](docs/opening.gif)

Drop your mark in from any side of the board, and every mark on it falls that way. Four in a row wins. The one restriction: you can’t tip the board straight back, so each drop also decides what your opponent isn’t allowed to do.

This is my 2019 project, [Extended Tic-Tac-Toe](public/2019), rebuilt from the idea up. The original had a 6x6 board, marks that fell to the bottom, four in a row, and a minimax opponent. All of that is still here. What changed is that gravity is now yours to move.

## Play

It’s live at [enqop.github.io/downside](https://enqop.github.io/downside/). To run it yourself, you need [Node.js](https://nodejs.org) 22 or newer.

```
git clone https://github.com/enqop/downside
cd downside
npm install
npm run dev
```

- **Five opponents**, from the actual 2019 AI to one that has solved the game.
- **A sealed guess.** Before each of your moves, the game writes down what it thinks you’ll do. After you move, the card turns over. It learns how you play as you go.
- **A look back.** After each game, see your chances move by move, find where it turned, and play on from there.
- **A daily puzzle** with exactly one winning first move.
- **Two players** on one screen, or by link: the whole game fits in the address, so there is no server.

Everything runs in the browser, and nothing leaves it. It works with a mouse, a finger or a keyboard.

## It’s solved

From an empty board, whoever goes first can force a win on the 19th move, and no sooner. The search takes about 7 seconds. A separate check then replays the winning strategy against every possible reply using only the rules, never the search’s own scores: 8,228 positions, all of them wins.

That’s why the last opponent always lets you go first. It’s lost from the start, and it’s counting on you not to know how.

```
cd engine && cargo run --release --bin prove
```

## Choosing the rules

I tried ten versions of the falling rule before settling on one, each playing itself 120 times from random openings.

| Rules on a 6x6 board | First player wins | Average length |
| --- | --- | --- |
| Drop from anywhere | 92% | 15 moves |
| Can’t repeat the last side | 95% | 15 moves |
| Quarter turns only | 86% | 16 moves |
| **Can’t tip straight back** | **41%** | **16 moves** |

These are shallow, fixed-depth games, so they compare the rules with each other and don’t measure perfect play.

```
cd engine && cargo run --release --bin rulesets -- 120
```

## The opponents

![Four games in progress, one in each opponent’s colours: pink for Instinct, green for Foresight, yellow for Reader and black for Solved.](docs/opponents.png)

| Opponent | How it plays |
| --- | --- |
| 2019 | My original minimax, ported with its bug. A branch that runs out of depth scores as a loss, so it believes every future it can’t see is a bad one. |
| Instinct | A 4 KB neural network with almost no lookahead. |
| Foresight | The same network, one move deeper. |
| Reader | Searches properly, then picks the good move that you in particular are likeliest to answer badly. |
| Solved | Plays from the proof when it can. When it’s losing, it sets the hardest trap it can find. |

Ratings from 120 games per pairing, with random play at 0:

| Player | Elo |
| --- | --- |
| The 2019 minimax | 369 |
| Network, one move deep (Instinct) | 812 |
| Search with no network, 100,000 positions | 902 |
| Network, two moves deep (Foresight) | 934 |
| Search with the network, 100,000 positions | 1139 |

The network started with random weights and learned from 156,000 games against itself. It looks at the three boards you could tip to next, reads each with the same weights, and adds them up. Where the marks sit now matters less than where they’ll fall.

## How it’s built

- `engine/` is Rust: bitboard rules, alpha-beta search, the network and its trainer. It compiles to an 86 KB WebAssembly file, network and opening book included.
- `src/rules.ts` is the same rules written to be read. The tests play 300 random games through both and compare every move.
- `src/scene.ts` is the board, in three.js. The rules decide where marks end up. A small physics simulation decides how they get there, and drives the sound.
- `src/sound.ts` makes every sound from scratch. X is wood, O is glazed clay, and each lane is a note.
- `src/reader.ts` is the model that guesses your next move.

```
npm test               # rules, opponents, puzzles
npm run test:engine    # the engine’s own tests, in Rust
npm run test:browser   # plays the built game in Chrome
npm run engine         # rebuild the WebAssembly
```

To train a new network, rank the opponents or mine new puzzles, see the comment at the top of each file in `engine/src/bin`.

MIT licensed.
