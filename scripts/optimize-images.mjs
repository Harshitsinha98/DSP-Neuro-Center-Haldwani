#!/usr/bin/env node
/**
 * Turns the original phone photos in /image into small WebP files for the
 * website. Only photos without identifiable patients are used; X-ray screens
 * that show patient names are deliberately left out.
 *
 *   npm run images
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const SRC = new URL("../image/", import.meta.url).pathname;
const OUT = new URL("../apps/website/public/photos/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

// name -> source file (and optional crop as fractions of the rotated image)
const PHOTOS = {
  exterior: { file: "84d60ec2-a182-448f-b9fa-e1fb0b122e45.JPG" },
  corridor: { file: "7e705c45-eb19-4ac4-9b80-62c8e139718d.JPG" },
  hallway: { file: "dc471b2c-20b0-4583-a636-f3cf9cca2f49.JPG" },
  reception: { file: "275d88b0-2d44-4109-b12c-f30daa881838.JPG" },
  xray: { file: "277ee818-d9bb-4c43-aeca-98f5d67ff533.JPG" },
  ncv: { file: "08ea2539-4aed-499a-a95c-c22044f3a7ae.JPG" },
  physio: { file: "5c8548ac-7c4b-4f92-9019-6c8aa81b7a1d.JPG" },
  physio2: { file: "d124aba3-a5d9-44d3-afd6-1d78e66f092b.JPG" },
  daycare: { file: "b8ccae13-c571-4301-85df-2b41ecc1ecea.JPG" },
  pharmacy: { file: "b321fcec-d2b6-4c8a-b900-86451b804aec.JPG" },
  // Crop away the framed picture above the doctor's chair.
  doctor: { file: "9df08679-6dfc-41ab-a113-f6a71da1e1e8.JPG", crop: [0, 0.3, 1, 1] },
  "doctor-desk": { file: "6a3af41b-5307-4d34-89c4-fa5d3d52e93c.JPG" },
  team: { file: "3620f633-3335-4172-9b9c-765575999c72.JPG" },
  certificate: { file: "8fb78186-9978-4945-8f24-153e1ed3e93e.JPG" },
};

const WIDTHS = [640, 1200];

for (const [name, { file, crop }] of Object.entries(PHOTOS)) {
  const base = sharp(join(SRC, file)).rotate();
  const meta = await base.metadata();
  const w = meta.autoOrient?.width ?? meta.width;
  const h = meta.autoOrient?.height ?? meta.height;
  for (const width of WIDTHS) {
    let img = sharp(join(SRC, file)).rotate();
    if (crop) img = img.extract({ left: Math.round(crop[0] * w), top: Math.round(crop[1] * h), width: Math.round((crop[2] - crop[0]) * w), height: Math.round((crop[3] - crop[1]) * h) });
    await img
      .resize({ width, withoutEnlargement: true })
      .modulate({ saturation: 0.92 })
      .webp({ quality: 74, effort: 5 })
      .toFile(join(OUT, `${name}-${width}.webp`));
  }
  console.log(`${name} (${w}x${h})`);
}
