# PortaBattle

A portable, single-page Pokémon battle sim with Gen 5-style combat rules, a custom battle mode, and a roguelike Challenge mode with shops and bosses.

## Run it
Browsers block loading local JSON from `file://`, so serve the folder over HTTP:

    python3 -m http.server 8000

then open http://localhost:8000. (On GitHub Pages it just works.)

## Folder layout
    index.html          the game
    datamon/            pokedex.json, moves.json, learnsets.json, items.json
    sprites/            gen5ani, gen5, ani, dex (+ -back variants)
    *.mp3               battle music (optional; missing files fall back automatically)
    download_assets.py  re-downloads data/ and sprites/ from Pokémon Showdown

Set `const HOST="."` in `index.html` to use the local copies instead of play.pokemonshowdown.com.

## Credits
Pokémon and all related names and sprites are trademarks and copyrights of Nintendo, Game Freak and Creatures Inc. Data and sprites come from Pokémon Showdown. This is a non-commercial fan project.
