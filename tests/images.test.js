import { expect, test } from "bun:test";
import { imageSize } from "../mods/omp-native/images.js";

const run = (cmd) => Bun.spawnSync(["sh", "-c", cmd]).exitCode === 0;

// Real files of each format come from ImageMagick; without it there is nothing to read.
test.skipIf(!run("magick -version >/dev/null"))("pixel sizes come from PNG, JPEG, GIF and WebP headers; anything else is unknown", () => {
  const dir = `${require("node:os").tmpdir()}/imgsize-${process.pid}`;
  require("node:fs").mkdirSync(dir, { recursive: true });
  const sizes = {};
  for (const ext of ["png", "jpg", "gif", "webp"]) {
    const f = `${dir}/a.${ext}`;
    if (!run(`magick -size 37x91 xc:red ${f}`)) continue;
    sizes[ext] = imageSize(new Uint8Array(require("node:fs").readFileSync(f)));
  }
  for (const ext of ["png", "jpg", "gif", "webp"]) expect([ext, sizes[ext]]).toEqual([ext, { w: 37, h: 91 }]);
  expect(imageSize(new TextEncoder().encode("not an image, just some longer text here"))).toBeNull();
});
