// Kerr null geodesics, G = c = M = E = 1. See Gralla & Lupsasca,
// https://arxiv.org/abs/1910.12881 eqs. 6–7. The camera is at infinity.
// Cache a lens map while the camera is stationary. Re-trace during orbit.
const spin = 0.8;
const a2 = spin * spin;
const horizonU = 1 / (1 + Math.sqrt(1 - a2));
type View = { time: number; inclination: number; azimuth: number };
const tau = Math.PI * 2;
const inner = 4.6; // truncated emitting disk, outside the prograde ISCO
const outer = 17;
const bands = 1024;
const sectors = 1024;
const texture = new Float32Array(bands * sectors);
const offset = new Uint32Array(bands);
const nextOffset = new Uint32Array(bands);
const speed = new Float32Array(bands);
const palette = new Uint32Array(4096);

function rgb(r: number, g: number, b: number) {
  return (255 << 24) | (b << 16) | (g << 8) | r;
}

let seed = 90210;
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}

// Periodic, multi-scale turbulent emissivity in log-radius and azimuth.
function makeDisk() {
  for (let octave = 0; octave < 6; octave++) {
    const cols = 7 << octave;
    const rows = 9 << octave;
    const field = Float32Array.from({ length: cols * (rows + 1) }, random);
    for (let j = 0; j < bands; j++) {
      const v = j * rows / bands;
      const row = Math.floor(v) * cols;
      const fy = v % 1;
      for (let i = 0; i < sectors; i++) {
        // Warp the finer eddies with the larger-scale flow.
        const warp = texture[j * sectors + i] * 0.016;
        const u = (1 + i / sectors - 0.3 * j / bands + warp) * cols;
        const x = row + Math.floor(u) % cols;
        const y = row + (Math.floor(u) + 1) % cols;
        const fx = u % 1;
        const f = (field[x] * (1 - fx) + field[y] * fx) * (1 - fy)
          + (field[x + cols] * (1 - fx) + field[y + cols] * fx) * fy;
        texture[j * sectors + i] += (f - 0.5) * (1.55 - octave * 0.15);
      }
    }
  }
  for (let i = 0; i < texture.length; i++) texture[i] = Math.exp(texture[i]);
  for (let j = 0; j < bands; j++) {
    const r = inner * (outer / inner) ** (j / (bands - 1));
    // Prograde circular angular velocity. 12 M per animation second.
    speed[j] = sectors * 12 / (tau * (r ** 1.5 + spin));
  }
  // False-colour exposure curve for the wide dynamic range of the disk.
  for (let i = 0; i < palette.length; i++) {
    const x = i / 180;
    palette[i] = rgb(255 * (1 - Math.exp(-2.1 * x ** 0.78)),
      250 * (1 - Math.exp(-1.15 * x ** 0.85)), 255 * (1 - Math.exp(-0.68 * x ** 1.05)));
  }
}

// Keep the same output resolution for every pose. Interpolate disk
// coordinates, never rendered colours, across smooth bundles of rays.
const width = 1200;
const height = 1000;
const stride = width + 1;
const size = stride * (height + 1);
const radius = new Float32Array(size);
const longitude = new Float32Array(size);
const energy = new Float32Array(size);
const unseen = -3, shadow = -2, sky = -1;
const image = new ImageData(width, height);
const pixels = new Uint32Array(image.data.buffer);
const indices = new Uint32Array(pixels.length);
const uv = new Uint32Array(pixels.length);
const flux = new Float32Array(pixels.length);
const surface = new OffscreenCanvas(width, height);
const ctx = surface.getContext("2d")!;
let count = 0;

function trace(view: View) {
  const inclination = view.inclination * Math.PI / 180;
  const si = Math.sin(inclination);
  const co = Math.cos(inclination);
  count = 0;
  pixels.fill(0);
  radius.fill(unseen);

  function ray(px: number, py: number) {
    const p = px + py * stride;
    if (radius[p] !== unseen) return p;
    const alpha = ((px + 0.5) / width - 0.5) * 48 + 0.35;
    const beta = (0.5 - (py + 0.5) / height) * 40;
    radius[p] = shadow;
    const l = -alpha * si;
    const q = beta * beta + (alpha * alpha - a2) * co * co;
    const k = q + (l - spin) ** 2;
    const b = q + l * l;
    const dt = 0.065 / Math.sqrt(b + 4);
    // Leapfrog in Mino time. u=1/r. Cartesian angular coordinates avoid
    // the pole singularity. Accumulate frame dragging separately in phi.
    let u = 0, du = 1, x = si, y = 0, z = co, phi = 0;
    let dx = -beta * co, dy = alpha, dz = beta * si;
    for (let step = 0; step < 240; step++) {
      const h = step === 0 ? dt / 2 : dt;
      du += h * u * (a2 - b + u * (3 * k - 2 * a2 * q * u));
      const w = b + 2 * a2 * z * z;
      dx -= h * w * x;
      dy -= h * w * y;
      dz += h * (a2 - w) * z;
      const mid = u + 0.5 * dt * du;
      const drag = dt * spin * mid * (2 - spin * l * mid) / (1 - 2 * mid + a2 * mid * mid);
      if (z * (z + dt * dz) <= 0 && dz !== 0) {
        const t = -z / dz;
        const r = 1 / (u + t * du);
        if (r > inner && r < outer) {
          const angle = view.azimuth + Math.atan2(y + t * dy, x + t * dx) - phi - drag * t / dt;
          radius[p] = Math.log(r / inner) / Math.log(outer / inner) * (bands - 1);
          longitude[p] = angle / tau * sectors;
          const omega = 1 / (r ** 1.5 + spin);
          const g = Math.sqrt(1 - 3 / r + 2 * spin / r ** 1.5)
            / ((1 + spin / r ** 1.5) * (1 - omega * l));
          const emission = (inner / r) ** 3 * (1 - Math.sqrt(inner / r));
          const fade = Math.min(1, (outer - r) / 6);
          energy[p] = 5450 * emission * g ** 4 * fade * fade * (3 - 2 * fade);
          break;
        }
      }
      u += dt * du;
      if (u >= horizonU) break;
      x += dt * dx;
      y += dt * dy;
      z += dt * dz;
      phi += drag;
      if (u <= 0) {
        radius[p] = sky;
        break;
      }
    }
    return p;
  }

  function emit(pixel: number, row: number, angle: number, light: number) {
    indices[count] = pixel;
    uv[count] = Math.round(row) * sectors + (Math.floor(angle) & (sectors - 1));
    flux[count++] = light;
  }

  function tile(x: number, y: number, n: number) {
    const a = ray(x, y);
    const start = x + y * width;
    if (n === 1) {
      if (radius[a] === shadow) pixels[start] = rgb(0, 0, 0);
      else if (radius[a] >= 0) emit(start, radius[a], longitude[a], energy[a]);
      return;
    }
    const b = ray(x + n, y);
    const c = ray(x, y + n);
    const d = ray(x + n, y + n);
    const lo = Math.min(radius[a], radius[b], radius[c], radius[d]);
    const hi = Math.max(radius[a], radius[b], radius[c], radius[d]);
    if (hi === sky && lo === sky) return;
    if (hi === shadow && n <= 2) {
      for (let j = 0; j < n; j++) pixels.fill(rgb(0, 0, 0), start + j * width, start + j * width + n);
      return;
    }
    // Resolve silhouettes, the photon ring and steep texture gradients
    // with smaller tiles. Longitude is periodic across the atan2 seam.
    const wrap = (v: number) => v - sectors * Math.round(v / sectors);
    const ab = wrap(longitude[b] - longitude[a]);
    const ac = wrap(longitude[c] - longitude[a]);
    const ad = wrap(longitude[d] - longitude[a]);
    if (lo < 0 || hi - lo > 90 || Math.max(Math.abs(ab), Math.abs(ac), Math.abs(ad)) > 48) {
      const h = n / 2;
      tile(x, y, h);
      tile(x + h, y, h);
      tile(x, y + h, h);
      tile(x + h, y + h, h);
      return;
    }
    for (let j = 0; j < n; j++) {
      const t = j / n;
      let r = radius[a] + (radius[c] - radius[a]) * t;
      let u = longitude[a] + ac * t;
      let e = energy[a] + (energy[c] - energy[a]) * t;
      const dr = (radius[b] + (radius[d] - radius[b]) * t - r) / n;
      const du = (ab + (ad - ab - ac) * t) / n;
      const de = (energy[b] + (energy[d] - energy[b]) * t - e) / n;
      for (let i = 0; i < n; i++) {
        emit(start + j * width + i, r, u, e);
        r += dr;
        u += du;
        e += de;
      }
    }
  }

  for (let y = 0; y < height; y += 8) {
    for (let x = 0; x < width; x += 8) tile(x, y, 8);
  }
}

function render(now: number) {
  // Cross-fade advected textures before differential rotation winds
  // individual eddies into perfectly concentric streaks.
  const epoch = Math.floor(now / 4);
  const phase = now / 4 - epoch;
  const blend = phase * phase * (3 - 2 * phase);
  for (let j = 0; j < bands; j++) {
    offset[j] = Math.round(phase * 4 * speed[j] + epoch * 317);
    nextOffset[j] = Math.round((phase - 1) * 4 * speed[j] + (epoch + 1) * 317);
  }
  for (let i = 0; i < count; i++) {
    const row = uv[i] >>> 10;
    const col = (uv[i] - offset[row]) & (sectors - 1);
    const nextCol = (uv[i] - nextOffset[row]) & (sectors - 1);
    const a = texture[row * sectors + col];
    const b = texture[row * sectors + nextCol];
    const intensity = flux[i] * (a + (b - a) * blend);
    pixels[indices[i]] = palette[Math.min(4095, Math.floor(intensity))];
  }
  ctx.putImageData(image, 0, 0);
  const frame = surface.transferToImageBitmap();
  self.postMessage(frame, { transfer: [frame] });
}

let camera: View | undefined;
self.onmessage = ({ data }: MessageEvent<View>) => {
  if (!camera) makeDisk();
  if (!camera || camera.inclination !== data.inclination || camera.azimuth !== data.azimuth) {
    trace(data);
    camera = data;
  }
  render(data.time);
};
