// The painted view behind a new chat, also used in the demo as a design returned in a chat.
const palettes = {
  Morning: [
    "#7dbde0",
    "#f2cead",
    "#ffe6bc",
    "#fff7db",
    "#829db0",
    "#637f90",
    "#356070",
    "#254457",
    "#163244",
  ],
  Evening: [
    "#716cb4",
    "#dc91aa",
    "#ffbf87",
    "#ffe6b0",
    "#ad7188",
    "#815c83",
    "#504875",
    "#303357",
    "#191f39",
  ],
  Night: [
    "#111333",
    "#333369",
    "#987597",
    "#feefcd",
    "#5d537f",
    "#403e69",
    "#27294c",
    "#171c39",
    "#0f1329",
  ],
};

export function periodAt(date) {
  const hour = date.getHours();
  return hour >= 6 && hour < 17 ? "Morning" : hour >= 17 && hour < 21 ? "Evening" : "Night";
}

export function paint(canvas, period) {
  const ctx = canvas.getContext("2d");
  const width = (canvas.width = 1560),
    height = (canvas.height = 440);
  const colors = palettes[period];
  const night = period === "Night";
  let seed = 29;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const sky = ctx.createLinearGradient(0, 0, 0, 340);
  sky.addColorStop(0, colors[0]);
  sky.addColorStop(0.56, colors[1]);
  sky.addColorStop(1, colors[2]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
  const sx = 1150,
    sy = night ? 103 : 189;
  const halo = ctx.createRadialGradient(sx, sy, 35, sx, sy, night ? 155 : 500);
  halo.addColorStop(0, colors[3] + (night ? "45" : "b0"));
  halo.addColorStop(1, colors[3] + "00");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, width, height);
  if (night) {
    for (let i = 0; i < 160; i++) {
      ctx.fillStyle = "rgba(255,255,255," + random() * 0.76 + ")";
      const r = 1 + random() * 2;
      ctx.fillRect(random() * width, random() * 260, r, r);
    }
  } else {
    for (let i = 0; i < 32; i++) {
      ctx.fillStyle = "#ffe5cf1c";
      const x = random() * width,
        y = 60 + random() * 170;
      ctx.beginPath();
      ctx.ellipse(x, y, 40 + random() * 190, random() * 5, -0.025, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.fillStyle = colors[3];
  ctx.beginPath();
  ctx.arc(sx, sy, night ? 32 : 51, 0, Math.PI * 2);
  ctx.fill();

  // Linearly interpolate silhouettes, then add roughness at several scales.
  const ranges = [
    [184, 215, 181, 245, 215, 199, 259, 242, 222, 275, 249, 211, 241, 164, 208, 153, 196],
    [155, 225, 206, 243, 202, 228, 242, 264, 305, 263, 280, 255, 211, 246, 206, 159, 156],
    [177, 169, 213, 252, 237, 281, 266, 292, 312, 309, 288, 320, 270, 256, 219, 187, 129],
    [218, 248, 265, 313, 307, 343, 363, 351, 382, 358, 350, 323, 321, 284, 267, 229, 221],
    [257, 280, 326, 344, 373, 384, 394, 412, 433, 421, 410, 390, 361, 357, 322, 291, 271],
  ];
  for (const [i, points] of ranges.entries()) {
    ctx.fillStyle = colors[i + 4];
    const ridge = [];
    let noise = 0;
    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let x = 0; x < width; x += 2) {
      const t = (x * (points.length - 1)) / width,
        index = Math.floor(t);
      noise = noise * 0.91 + (random() - 0.5) * 7;
      const y =
        points[index] +
        (t - index) * (points[index + 1] - points[index]) +
        Math.sin(x / 25 + i * 9) * 5 +
        noise;
      ridge.push(y);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(width, height);
    ctx.closePath();
    ctx.fill();
    if (i < 3) continue;
    for (let x = 0; x < width; x += 2) {
      const y = ridge[x / 2] + 3;
      const h = (3 + random() ** 3 * (i === 4 ? 53 : 20)) * (0.5 + Math.abs(x / width - 0.5));
      ctx.beginPath();
      ctx.moveTo(x - h * 0.17, y);
      ctx.lineTo(x, y - h);
      ctx.lineTo(x + h * 0.17, y);
      ctx.fill();
    }
  }
  if (!night) {
    ctx.strokeStyle = colors[7];
    ctx.lineWidth = 2.4;
    for (const [x, y, s] of [
      [902, 123, 11],
      [954, 99, 14],
      [992, 116, 8],
      [884, 94, 7],
      [1028, 86, 9],
    ]) {
      ctx.beginPath();
      ctx.moveTo(x - s, y - s * 0.4);
      ctx.quadraticCurveTo(x - s * 0.25, y - s * 0.35, x, y + s * 0.2);
      ctx.quadraticCurveTo(x + s * 0.35, y - s * 0.42, x + s, y - s * 0.45);
      ctx.stroke();
    }
  }
  const pixels = ctx.getImageData(0, 0, width, height);
  for (let p = 0; p < pixels.data.length; p += 4) {
    const delta = (random() - 0.5) * 13;
    for (let j = 0; j < 3; j++) pixels.data[p + j] += delta;
  }
  ctx.putImageData(pixels, 0, 0);
}
