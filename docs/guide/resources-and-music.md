# Library and music

[← Guide](README.md) · [README](../../README.md)

The left column has three tabs: **Media** (the project's files), **Library** and **Music**.

![Library tab](../screenshots/resources.png)

## The Library

The **Library** is a folder of yours, the same for every project: by default `Documents\ChrisCut\Resources` (named in the app's language: `Recursos`, `素材`; an existing one is used whatever its language). Change it from the folder button at the top of the tab (or with `serve --recursos D:\my-folder` or the `CHRISCUT_RECURSOS` variable). The tab shows the folder **as it is on disk**, with its subfolders to any depth: organise it as you like, in the tab or in your file manager. Hidden files and files the editor does not read are left out.

- **Adding always copies** into the library: "＋" › Files…, a drop on a folder of the tab, or **Save to library…** in the menu of a file of the Media tab or of a clip on the timeline. The original stays where it was.
- **New folder**, **Rename**, **Move** (drag an item onto a folder) and **Delete** are in the "⋯" menu of each row. A folder that is not empty asks before it is deleted.
- **Search** filters by the file's name, its tags and its description.
- **Use** (or a drag to the timeline) puts **one clip** of the file at the playhead (or where you dropped it), on a new track, with what the file comes with. Nothing else moves.

An empty library starts with four folders: **Transitions** (keyed in green, covering the frame), **Logos** (top-right corner, 22% of the width, 90% opacity), **Bumpers** (covering the frame) and **Music** (30% volume, ducking under speech, 2 s fade out). These are ordinary folders: rename them, delete them or change what they give.

## A file that comes ready

Double-click a file (or "⋯" › **Comes with…**) to say how its clip should look every time: a chroma key and its colour (the eyedropper measures it), how it fits, a corner and a width, opacity, the length of a picture, volume, ducking, fades, a sound that plays with it, and for an animation its role and its texts. **Copy from clip** takes all of it from the clip selected on the timeline. Tags and a one-line description help you, and the assistant, find it.

A **folder** can come with settings too: every file under it gets them, unless the file says otherwise (switch a setting off on the file to drop what the folder gives). The marks next to a name show what it comes with.

## When you add a file

- A video or picture on a **solid background colour** (green, blue, magenta or any other) is measured on your computer, without AI and without sending anything anywhere: in a folder that is already keyed the colour is corrected by itself; elsewhere a small window offers the chroma key in that colour.
- The **same file twice** is noticed: the window says which one it already is, and adds it again only if you ask.
- A file **renamed** in the file manager keeps its settings.
- A file can bring a **sound** that plays together ("Plays together" in its settings): one Use places both, and one undo removes both.

## Animations as models

A HyperFrames or Remotion animation can live in the library like any file ("＋" › Animation file… or Animation folder…, or **Save to library…** on an animation's clip, which keeps its texts). Using it copies it once into the project's animations folder; each Use is a new clip whose texts you change in the inspector. A Remotion animation is shown greyed out until Remotion is installed in Settings.

The assistant sees the library too: it knows its folders, uses what fits before making or downloading anything, and can keep things in it when you ask ("save this lower third in my library").

![Music tab](../screenshots/music.png)

**Music** searches background tracks in public catalogs. Nothing is downloaded until you ask:

- **Kevin MacLeod** (incompetech.com): ~1,400 tracks made for video, with genre, mood, duration and sort filters. **CC BY 4.0** license: you can use them, including in monetized videos, **with credit**.
- **Openverse**: thousands of Creative Commons tracks (Jamendo and others). Each track has its own license; those marked **NC** (orange) can't be used commercially; check "Commercial use" to hide them. Without an account, Openverse limits searches per minute; if the warning appears, wait the seconds shown.
- **▶ listens before downloading**: the audio streams from the catalog, nothing is saved. **Download and use** saves it in the library's `Music` folder and puts it in the video; **⬇** only downloads. A track already downloaded shows "✓ downloaded" and isn't downloaded again.
- The credit the license asks for is kept with the file and in the project. The **Credits** button (Media tab) gathers the credits of everything in the edit, ready to copy into the video description.
- If your network uses a proxy, set `HTTPS_PROXY` before opening the editor.
