# Resources, music and sound effects

[← Guide](README.md) · [README](../../README.md)

The left column has three tabs: **Media** (the project's files), **Resources** and **Sounds** (music and sound effects).

![Resources tab](../screenshots/resources.png)

**Resources** is a folder of yours, the same for every project: by default `Documents\ChrisCut\Resources` (named in the app's language: `Recursos`, `素材`; an existing one is used whatever its language) (change it with `serve --recursos D:\my-folder` or the `CHRISCUT_RECURSOS` variable). It has five subfolders; put files in them from the file manager, with each category's "+ Add…", by dragging files onto the category, or with the ☆ of an item in the Media tab. **Use** puts each type in the right place (you can also drag to the timeline):

| Category | What "Use" does |
|---|---|
| **Transitions** (videos with a green, blue or magenta background) | "Transitions" track, centered on the cut nearest the cursor, with chroma key (blue/magenta if the file name says so) |
| **Logos** (PNG with transparency) | "Logos" track on top, top-right corner, ~22% of the width, for the whole video |
| **Intros and outros** | **Start** pushes the edit (and the subtitles) later; **End** places it after the last clip |
| **Music** | "Music" track, from the start, 30% volume and a 2 s fade out |
| **Sound effects** | "Effects" track, at the cursor, whole, 70% volume; two effects that overlap get a second "Effects" track |

![Sounds tab](../screenshots/music.png)

**Sounds** has two faces, **Music** and **Effects**, each with its sources: the free catalogs first, **Create** last.

**Music** searches background tracks in public catalogs. Nothing is downloaded until you ask:

- **Kevin MacLeod** (incompetech.com): ~1,400 tracks made for video, with genre, mood, duration and sort filters. **CC BY 4.0** license: you can use them, including in monetized videos, **with credit**.
- **Openverse**: thousands of Creative Commons tracks (Jamendo and others). Each track has its own license; those marked **NC** (orange) can't be used commercially; check "Commercial use" to hide them. Without an account, Openverse limits searches per minute; if the warning appears, wait the seconds shown.
- **▶ listens before downloading**: the audio streams from the catalog, nothing is saved. **Download and use** saves it in `Resources\Music` and puts it in the video; **⬇** only downloads. A track already downloaded shows "✓ downloaded" and isn't downloaded again.
- The credit the license asks for is kept with the file and in the project. The **Credits** button (Media tab) gathers the credits of everything in the edit, ready to copy into the video description.
- If your network uses a proxy, set `HTTPS_PROXY` before opening the editor.

**Effects** searches free sound effects in **Openverse** (Creative Commons sounds, mostly from Freesound: a whoosh, a click, applause), the same way: ▶ listens, **Download and use** saves the sound in `Resources\Sound effects` and puts it **at the cursor, on the "Effects" track, at 70%**. Each sound has its own license, kept with the file.

**Create** (in both faces) has a sound made to order by **ElevenLabs** from a description, with the credits of the key you set up in Settings › Transcription:

- **An effect:** describe the sound (the shortcuts Whoosh, Pop, Click, Riser, Impact and Applause write a description you can change), leave **Length** empty for ElevenLabs to choose it or type the seconds (0.5 to 30).
- **Music:** describe the style, mood, instruments and tempo. **Length** starts as the length of your video (3 s to 10 min) and **No vocals** is on, so nobody sings over your speech.
- The button says **about how many credits** it costs before anything is asked (an estimate). Each result is a file in `Resources\Sound effects` or `Resources\Music`, with ▶, **Use** (an effect at the cursor; music under the whole video, like catalog music) and **Another** (a new version of the same description, paid again). You can also drag a result to the timeline. The same request is never paid twice: asking again for something already made answers from your resources.
- Without a key the tab says so, with a button to Settings; when the credits ran out or the plan does not include it, ElevenLabs' reason shows where the result would be. The free ElevenLabs plan may not include music, nor commercial use of what it generates: check your plan.
- The description is what goes to ElevenLabs (see the terms in About).
