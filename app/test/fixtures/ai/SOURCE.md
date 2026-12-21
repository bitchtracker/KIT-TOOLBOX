Test photos for the AI vision tools (Remove Background, Blur Faces). Both are US government (NASA) photographs in the public domain,
downloaded from Wikimedia Commons at 1280 px width:

- `portrait.jpg` / `portrait.png`: https://commons.wikimedia.org/wiki/File:Neil_Armstrong_pose.jpg (public domain, NASA)
- `crew.jpg` / `crew.png`: https://commons.wikimedia.org/wiki/File:Apollo_11_Crew.jpg (public domain, NASA)
- `face-pan.mp4`: 6 s, 480×480 clip with a sine tone, cut with ffmpeg from `portrait.jpg` (a crop window panning across the photo, so the face moves through the frame).

Fixtures added for Auto Blur (Phase 6B; test-only, not distributed with the app). Originals from Wikimedia Commons, resized to at most 1600 px:
- `plate-car.jpg` / `plate-car.png`: File:1933 Ford V8 pickup California license plate.jpg (CC BY 2.0). A close-up of a California plate.
- `crosswalk.jpg`: File:"Respect the Crosswalk" - Flickr - Diego3336.jpg (CC BY 2.0). Pedestrians (and a few small faces), with text.
- `laptop.jpg`: File:Laptop with many charts on screen on cluttered desk.jpg (CC0). A laptop and a phone screen.
- `plate-pan.mp4` (3 s, 960×720, 25 fps) and `text-pan.mp4` (3 s, 800×560): crop windows panning over `plate-car.jpg` and `../text.png` (made with ffmpeg), so plate and text boxes move through the frame.
