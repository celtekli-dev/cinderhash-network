import { existsSync } from "node:fs";
import { join } from "node:path";
import { app, nativeImage, type NativeImage } from "electron";

/** build/icon.png in development, a copy in resources/ when packaged; empty image if missing. */
export function loadAppIcon(): NativeImage {
  const candidate = app.isPackaged
    ? join(process.resourcesPath, "icon.png")
    : join(app.getAppPath(), "build", "icon.png");
  if (!existsSync(candidate)) return nativeImage.createEmpty();
  const image = nativeImage.createFromPath(candidate);
  return image.isEmpty() ? nativeImage.createEmpty() : image;
}

/** Small multi-resolution image so the tray icon stays crisp at 100/150/200 % scaling. */
export function trayImage(icon: NativeImage): NativeImage {
  if (icon.isEmpty()) return icon;
  const image = nativeImage.createEmpty();
  for (const [scaleFactor, size] of [
    [1, 16],
    [1.5, 24],
    [2, 32],
  ] as const) {
    image.addRepresentation({
      scaleFactor,
      width: size,
      height: size,
      buffer: icon.resize({ width: size, height: size, quality: "best" }).toPNG(),
    });
  }
  return image;
}
