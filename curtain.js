(() => {
  const canvas = document.getElementById('curtain-canvas');
  if (!(canvas instanceof HTMLCanvasElement)) return;

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduceMotion = reducedMotionQuery.matches;

  // Cloth simulation grid (power-of-two dimensions for universal WebGL1 texture support)
  const GW = 64;
  const GH = 32;
  const COUNT = GW * GH;

  // dx: horizontal pleat sway, dz: depth billow toward/away from viewer
  const dx = new Float32Array(COUNT);
  const vx = new Float32Array(COUNT);
  const dz = new Float32Array(COUNT);
  const vz = new Float32Array(COUNT);
  const texData = new Uint8Array(COUNT * 4);

  const pointer = {
    x: 0.5,
    y: 0.5,
    lastX: 0,
    lastY: 0,
    hasLast: false,
    energy: 0,
    smoothX: 0.5,
    smoothY: 0.5,
  };

  let width = 0;
  let height = 0;
  let dpr = 1;
  let clock = 0;
  let lastTime = performance.now();
  let rafId = 0;

  function idx(r, c) {
    return r * GW + c;
  }

  function applyImpulse(clientX, clientY, moveX, moveY) {
    const nx = Math.max(0, Math.min(1, clientX / Math.max(1, width)));
    const ny = Math.max(0, Math.min(1, clientY / Math.max(1, height)));

    pointer.x = nx;
    pointer.y = ny;
    pointer.energy = Math.min(1, pointer.energy + 0.24);

    if (reduceMotion) return;

    const normVx = Math.max(-0.08, Math.min(0.08, moveX / Math.max(1, width)));
    const speed = Math.min(1.5, Math.hypot(moveX, moveY) / 22);

    for (let r = 1; r < GH; r++) {
      const v = r / (GH - 1);
      const dy = v - ny;
      const yFalloff = Math.exp(-(dy * dy) / 0.11);
      if (yFalloff < 0.01) continue;

      // Top edge stays pinned to the rigging; lower cloth flows freely
      const drapeWeight = v * v * (3 - 2 * v);

      for (let c = 0; c < GW; c++) {
        const u = c / (GW - 1);
        const ddx = u - nx;
        const xFalloff = Math.exp(-(ddx * ddx) / 0.018);
        if (xFalloff < 0.01) continue;

        const influence = yFalloff * xFalloff * (0.25 + 0.75 * drapeWeight);
        const partSign = ddx >= 0 ? 1 : -1;
        const partForce = partSign * Math.exp(-(ddx * ddx) / 0.005) * speed * 0.28;

        const i = idx(r, c);
        vx[i] += (normVx * 6.5 + partForce) * influence;
        vz[i] += (0.22 + speed * 0.35) * influence * (1 - Math.abs(ddx) * 3.0);
      }
    }
  }

  function onPointerMove(e) {
    if (e.pointerType === 'touch') return;
    if (!pointer.hasLast) {
      pointer.lastX = e.clientX;
      pointer.lastY = e.clientY;
      pointer.hasLast = true;
    }
    const mx = e.clientX - pointer.lastX;
    const my = e.clientY - pointer.lastY;
    pointer.lastX = e.clientX;
    pointer.lastY = e.clientY;
    applyImpulse(e.clientX, e.clientY, mx, my);
  }

  function onPointerDown(e) {
    pointer.lastX = e.clientX;
    pointer.lastY = e.clientY;
    pointer.hasLast = true;
    applyImpulse(e.clientX, e.clientY, 0, 0);
  }

  function onTouchStart(e) {
    const t = e.touches[0];
    if (!t) return;
    pointer.lastX = t.clientX;
    pointer.lastY = t.clientY;
    pointer.hasLast = true;
    applyImpulse(t.clientX, t.clientY, 0, 0);
  }

  function onTouchMove(e) {
    const t = e.touches[0];
    if (!t) return;
    if (!pointer.hasLast) {
      pointer.lastX = t.clientX;
      pointer.lastY = t.clientY;
      pointer.hasLast = true;
    }
    const mx = t.clientX - pointer.lastX;
    const my = t.clientY - pointer.lastY;
    pointer.lastX = t.clientX;
    pointer.lastY = t.clientY;
    applyImpulse(t.clientX, t.clientY, mx, my);
  }

  function onPointerLeave() {
    pointer.hasLast = false;
  }

  function stepPhysics(dt) {
    const subSteps = 2;
    const subDt = dt / subSteps;

    pointer.energy = Math.max(0, pointer.energy - dt * 0.55);
    pointer.smoothX += (pointer.x - pointer.smoothX) * Math.min(1, dt * 8);
    pointer.smoothY += (pointer.y - pointer.smoothY) * Math.min(1, dt * 8);

    const restoreK = 7.5;
    const horizK = 26.0;
    const vertK = 19.0;
    const damp = Math.exp(-2.85 * subDt);

    for (let s = 0; s < subSteps; s++) {
      for (let r = 1; r < GH; r++) {
        for (let c = 0; c < GW; c++) {
          const i = idx(r, c);
          const cx = dx[i];
          const cz = dz[i];

          let fx = -cx * restoreK;
          let fz = -cz * (restoreK * 1.15);

          if (c > 0) {
            fx += (dx[idx(r, c - 1)] - cx) * horizK;
            fz += (dz[idx(r, c - 1)] - cz) * horizK;
          }
          if (c < GW - 1) {
            fx += (dx[idx(r, c + 1)] - cx) * horizK;
            fz += (dz[idx(r, c + 1)] - cz) * horizK;
          }

          fx += (dx[idx(r - 1, c)] - cx) * vertK;
          fz += (dz[idx(r - 1, c)] - cz) * vertK;

          if (r < GH - 1) {
            fx += (dx[idx(r + 1, c)] - cx) * (vertK * 0.75);
            fz += (dz[idx(r + 1, c)] - cz) * (vertK * 0.75);
          }

          vx[i] = (vx[i] + fx * subDt) * damp;
          vz[i] = (vz[i] + fz * subDt) * damp;
        }
      }

      for (let r = 1; r < GH; r++) {
        for (let c = 0; c < GW; c++) {
          const i = idx(r, c);
          dx[i] = Math.max(-1, Math.min(1, dx[i] + vx[i] * subDt));
          dz[i] = Math.max(-1, Math.min(1, dz[i] + vz[i] * subDt));
        }
      }
    }
  }

  function packFieldTexture() {
    for (let i = 0; i < COUNT; i++) {
      // Encode [-1, 1] into 16-bit unsigned integer across two 8-bit channels
      const qx = Math.max(0, Math.min(65535, Math.round(dx[i] * 32767 + 32768)));
      const qz = Math.max(0, Math.min(65535, Math.round(dz[i] * 32767 + 32768)));
      const p = i * 4;
      texData[p] = (qx >> 8) & 255;
      texData[p + 1] = qx & 255;
      texData[p + 2] = (qz >> 8) & 255;
      texData[p + 3] = qz & 255;
    }
  }

  // ─── WebGL1 Per-Pixel Velvet Renderer ────────────────────────────────────────

  const gl = canvas.getContext('webgl', {
    alpha: false,
    antialias: true,
    depth: false,
    stencil: false,
    powerPreference: 'high-performance',
  });

  function initWebGL() {
    if (!gl) return null;

    const vertSrc = `
      attribute vec2 aPos;
      varying vec2 vUv;
      void main() {
        vUv = aPos * 0.5 + 0.5;
        gl_Position = vec4(aPos, 0.0, 1.0);
      }
    `;

    const fragSrc = `
      precision highp float;
      varying vec2 vUv;

      uniform sampler2D uField;
      uniform vec2 uResolution;
      uniform float uTime;
      uniform vec2 uPointer;
      uniform float uPointerEnergy;

      const vec2 GRID_SIZE = vec2(64.0, 32.0);
      const float PI = 3.14159265359;

      // Decode 16-bit signed displacement from packed RG/BA channels
      vec2 decodeTexel(vec2 cell) {
        vec2 clamped = clamp(cell, vec2(0.0), GRID_SIZE - 1.0);
        vec2 uv = (clamped + 0.5) / GRID_SIZE;
        vec4 t = texture2D(uField, uv);
        float vx = (t.r * 65280.0 + t.g * 255.0 - 32768.0) / 32767.0;
        float vz = (t.b * 65280.0 + t.a * 255.0 - 32768.0) / 32767.0;
        return vec2(vx, vz);
      }

      // C2-continuous quintic interpolation over the 64x32 cloth physics field (zero grid seams)
      vec2 sampleClothField(vec2 uv) {
        vec2 pos = clamp(uv, 0.0, 1.0) * (GRID_SIZE - 1.0);
        vec2 base = floor(pos);
        vec2 f = pos - base;
        vec2 s = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);

        vec2 c00 = decodeTexel(base);
        vec2 c10 = decodeTexel(base + vec2(1.0, 0.0));
        vec2 c01 = decodeTexel(base + vec2(0.0, 1.0));
        vec2 c11 = decodeTexel(base + vec2(1.0, 1.0));

        return mix(mix(c00, c10, s.x), mix(c01, c11, s.x), s.y);
      }

      // Continuous surface height of the hanging velvet curtain at normalized screen (u, vFromTop)
      float curtainHeight(vec2 uvTop) {
        vec2 field = sampleClothField(uvTop);
        float v = uvTop.y;
        float drape = smoothstep(0.0, 1.0, v);
        float fineSway = drape * drape;

        // Ultra-fine autonomous breathing air current (barely perceptible, silky organic motion)
        float air1 = sin(uTime * 0.22 + uvTop.x * 5.2 - v * 2.1) * 0.0085;
        float air2 = cos(uTime * 0.14 - uvTop.x * 8.4 + v * 1.6) * 0.0045;
        float air3 = sin(uTime * 0.31 + uvTop.x * 13.5 + v * 3.4) * 0.0022;
        float idleShift = (air1 + air2 + air3) * (0.22 + 0.78 * fineSway);

        // Horizontal fabric coordinate shifted by interactive sway + gentle idle current
        float u = uvTop.x - field.x * 0.095 - idleShift;

        // Aspect-normalized fold count so pleats stay lush on both desktop and mobile
        float aspect = clamp(uResolution.x / max(1.0, uResolution.y), 0.55, 2.2);
        float primaryCount = mix(10.5, 19.5, (aspect - 0.55) / 1.65);

        // Primary heavy cinema pleats (rounded ridges & deep soft valleys)
        float ph1 = u * primaryCount * PI * 2.0 + sin(u * 4.3 + uTime * 0.12) * 0.35;
        float f1 = cos(ph1);
        // Subtle second harmonic rounds the crest and narrows the deep shadow groove
        float f2 = cos(ph1 * 2.0) * 0.16;

        // Secondary organic cloth drape ripples
        float sub1 = sin(u * primaryCount * 0.52 * PI * 2.0 + v * 2.4 - uTime * 0.17) * 0.24;
        float sub2 = cos(u * primaryCount * 1.48 * PI * 2.0 - v * 3.1 + uTime * 0.19) * 0.10;

        // Fine vertical gathering tension near the top rigging rod
        float topPinch = (1.0 - smoothstep(0.0, 0.28, v)) * cos(u * primaryCount * 2.0 * PI * 2.0) * 0.14;

        // Slow vertical traveling shimmer ripple from the interactive cloth billow
        float billow = field.y * 0.95 + sin(v * 4.5 - uTime * 0.26 + u * 6.0) * 0.045 * drape;

        return (f1 + f2) * 0.52 + (sub1 + sub2) * (0.35 + 0.65 * drape) + topPinch + billow;
      }

      // Tiny triangular-distribution noise to eliminate 8-bit dark banding completely
      float dither(vec2 p) {
        float n = fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
        return (n - 0.5) / 255.0;
      }

      void main() {
        // Flip Y so v = 0.0 is top (curtain rod), v = 1.0 is bottom
        vec2 uvTop = vec2(vUv.x, 1.0 - vUv.y);

        // Analytical finite-difference normal over continuous heightfield (zero polygons)
        vec2 eps = vec2(1.2 / max(1.0, uResolution.x), 1.2 / max(1.0, uResolution.y));
        float hC = curtainHeight(uvTop);
        float hL = curtainHeight(uvTop - vec2(eps.x, 0.0));
        float hR = curtainHeight(uvTop + vec2(eps.x, 0.0));
        float hU = curtainHeight(uvTop - vec2(0.0, eps.y));
        float hD = curtainHeight(uvTop + vec2(0.0, eps.y));

        float dHx = (hR - hL) / (2.0 * eps.x);
        float dHy = (hD - hU) / (2.0 * eps.y);

        // Scale slope for natural soft-fabric normal curvature
        vec3 N = normalize(vec3(-dHx * 0.055, dHy * 0.038, 1.0));
        vec3 V = normalize(vec3((0.5 - uvTop.x) * 0.22, (uvTop.y - 0.45) * 0.18, 1.0));

        // Primary warm overhead stage spotlight (subtle theater projection light)
        vec3 lightPos1 = vec3(0.5, -0.18, 0.78);
        vec3 fragPos = vec3(uvTop.x, uvTop.y, hC * 0.04);
        vec3 L1 = normalize(lightPos1 - fragPos);
        float dist1 = length(lightPos1 - fragPos);
        float atten1 = 1.0 / (1.0 + 0.85 * dist1 * dist1);

        // Soft secondary ambient bounce from the center cinema screen
        vec3 lightPos2 = vec3(0.5, 0.46, 0.55);
        vec3 L2 = normalize(lightPos2 - fragPos);
        float dist2 = length(lightPos2 - fragPos);
        float atten2 = 1.0 / (1.0 + 2.1 * dist2 * dist2);

        // Interactive subtle warm halo where cursor/touch glides across the velvet
        vec3 pointerPos = vec3(uPointer.x, uPointer.y, 0.36);
        vec3 L3 = normalize(pointerPos - fragPos);
        float pDist = length(pointerPos.xy - uvTop);
        float pointerGlow = exp(-(pDist * pDist) / 0.055) * uPointerEnergy;

        float NdotV = clamp(dot(N, V), 0.0, 1.0);
        float NdotL1 = max(dot(N, L1), 0.0);
        float NdotL2 = max(dot(N, L2), 0.0);
        float NdotL3 = max(dot(N, L3), 0.0);

        // Velvet BRDF: deep shadow absorption in valleys + silky grazing-angle retro-reflection
        float foldDepth = clamp(hC * 0.5 + 0.5, 0.0, 1.0);
        float valleyAO = mix(0.24, 1.0, smoothstep(0.05, 0.88, foldDepth));
        float grazingSheen = pow(1.0 - NdotV, 2.25);

        // Micro-weave anisotropy shimmer so fabric feels tactile rather than plastic
        float weave = 0.96 + 0.04 * sin(uvTop.x * uResolution.x * 0.45) * cos(uvTop.y * uResolution.y * 0.45);

        // un episod. theater velvet palette (#0A0A0C shadows -> deep burgundy -> #C85A4A sheen)
        vec3 obsidian = vec3(0.024, 0.020, 0.028);
        vec3 velvetBody = vec3(0.165, 0.068, 0.080);
        vec3 terracottaSheen = vec3(0.784, 0.353, 0.290); // #C85A4A
        vec3 screenWarm = vec3(0.92, 0.78, 0.74);

        vec3 baseColor = mix(obsidian, velvetBody, valleyAO);

        // Diffuse velvet scatter
        vec3 diffuse =
          baseColor * (NdotL1 * atten1 * 1.45 + NdotL2 * atten2 * 0.72) * valleyAO;

        // Grazing velvet fuzz catching overhead theater light & center screen glow
        float sheenMask1 = grazingSheen * (0.25 + 0.75 * pow(NdotL1, 0.75)) * atten1 * valleyAO;
        float sheenMask2 = grazingSheen * (0.20 + 0.80 * pow(NdotL2, 0.8)) * atten2 * valleyAO;
        float sheenMaskP = (0.35 * grazingSheen + 0.65 * NdotL3) * pointerGlow * valleyAO;

        vec3 sheen =
          terracottaSheen * (sheenMask1 * 0.42 + sheenMaskP * 0.28) +
          mix(terracottaSheen, screenWarm, 0.45) * (sheenMask2 * 0.24);

        // Soft top-rod rigging shadow & subtle auditorium edge falloff
        float topRodShadow = smoothstep(0.0, 0.16, uvTop.y);
        float edgeVignette = 1.0 - smoothstep(0.32, 0.92, length((uvTop - vec2(0.5, 0.46)) * vec2(1.05, 0.92)));

        vec3 color = obsidian * 0.92 + (diffuse + sheen) * weave * (0.35 + 0.65 * edgeVignette);
        color *= mix(0.28, 1.0, topRodShadow);

        // Subtle warm cinema-grade tone curve + dither
        color = color / (1.0 + color * 0.35);
        color = pow(max(color, 0.0), vec3(0.96));
        color += dither(gl_FragCoord.xy);

        gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
      }
    `;

    function compile(type, source) {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    }

    const vs = compile(gl.VERTEX_SHADER, vertSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fragSrc);
    if (!vs || !fs) return null;

    const program = gl.createProgram();
    if (!program) return null;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }

    gl.useProgram(program);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );

    const aPos = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const fieldTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, fieldTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    const uField = gl.getUniformLocation(program, 'uField');
    const uResolution = gl.getUniformLocation(program, 'uResolution');
    const uTime = gl.getUniformLocation(program, 'uTime');
    const uPointer = gl.getUniformLocation(program, 'uPointer');
    const uPointerEnergy = gl.getUniformLocation(program, 'uPointerEnergy');

    gl.uniform1i(uField, 0);

    return {
      resize() {
        const rect = canvas.getBoundingClientRect();
        width = Math.max(1, rect.width || window.innerWidth);
        height = Math.max(1, rect.height || window.innerHeight);
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        gl.viewport(0, 0, canvas.width, canvas.height);
      },
      render() {
        packFieldTexture();
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, fieldTex);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          GW,
          GH,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          texData
        );

        gl.uniform2f(uResolution, width, height);
        gl.uniform1f(uTime, clock);
        gl.uniform2f(uPointer, pointer.smoothX, pointer.smoothY);
        gl.uniform1f(uPointerEnergy, pointer.energy);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      },
    };
  }

  // ─── Continuous 2D Fallback (no polygons/squares) ────────────────────────────

  function initFallback2D() {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    return {
      resize() {
        const rect = canvas.getBoundingClientRect();
        width = Math.max(1, rect.width || window.innerWidth);
        height = Math.max(1, rect.height || window.innerHeight);
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      },
      render() {
        ctx.fillStyle = '#0A0A0C';
        ctx.fillRect(0, 0, width, height);

        const folds = 22;
        for (let i = 0; i < folds; i++) {
          const u = (i + 0.5) / folds;
          const sway = Math.sin(clock * 0.25 + i * 0.6) * 8;
          const x = u * width + sway;
          const w = (width / folds) * 1.15;
          const grad = ctx.createLinearGradient(x - w * 0.5, 0, x + w * 0.5, 0);
          grad.addColorStop(0, 'rgba(8, 6, 9, 0.95)');
          grad.addColorStop(0.5, 'rgba(54, 22, 25, 0.55)');
          grad.addColorStop(1, 'rgba(8, 6, 9, 0.95)');
          ctx.fillStyle = grad;
          ctx.fillRect(x - w * 0.5, 0, w, height);
        }
      },
    };
  }

  const renderer = initWebGL() || initFallback2D();
  if (!renderer) return;

  function frame(now) {
    const dt = Math.min(0.034, Math.max(0.004, (now - lastTime) / 1000));
    lastTime = now;

    if (!reduceMotion && !document.hidden) {
      clock += dt;
      stepPhysics(dt);
    }

    renderer.render();

    if (!reduceMotion && !document.hidden) {
      rafId = window.requestAnimationFrame(frame);
    } else {
      rafId = 0;
    }
  }

  function startLoop() {
    if (rafId) return;
    lastTime = performance.now();
    rafId = window.requestAnimationFrame(frame);
  }

  function onVisibilityChange() {
    if (document.hidden) {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    } else if (!reduceMotion) {
      startLoop();
    }
  }

  function onReducedMotionChange(e) {
    reduceMotion = e.matches;
    if (reduceMotion && rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
      renderer.render();
    } else if (!reduceMotion) {
      startLoop();
    }
  }

  renderer.resize();
  renderer.render();

  if (!reduceMotion) {
    startLoop();
  }

  window.addEventListener('resize', () => {
    renderer.resize();
    renderer.render();
  });
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerdown', onPointerDown, { passive: true });
  window.addEventListener('pointerleave', onPointerLeave, { passive: true });
  window.addEventListener('touchstart', onTouchStart, { passive: true });
  window.addEventListener('touchmove', onTouchMove, { passive: true });
  document.addEventListener('visibilitychange', onVisibilityChange);
  reducedMotionQuery.addEventListener('change', onReducedMotionChange);
})();
