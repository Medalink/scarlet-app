// The live Survey renderer: draws the Survey look of one map from its prepared parts (live-job.js) with WebGL2, for any
// view rectangle at the canvas's device pixels. Plain ES module, no dependencies. It does no decoding and no preparing;
// it only moves what live-job.js made onto the GPU, a slice at a time, so the caller can keep the page responsive.
//
//   const live = createLive();            // null when the WebView has no WebGL2
//   await live.ready;                     // the shaders are compiled and linked (rejects when they are not; live.broken() is then
//                                         // true unless the context was lost meanwhile)
//   await live.settled(signal);           // resolves once the GPU has run everything issued so far; await it before begin() and
//                                         // before finish(), so their error checks do not make the page wait for the GPU;
//                                         // rejects once the optional AbortSignal aborts
//   const map = live.begin(head);         // the "head" message: allocates the map's textures; throws, with nothing left on the GPU,
//                                         // when the grid is larger than the GPU's textures or the context is lost
//   for (const _ of live.upload(map, part)) …   // one "level", "blur", "roofs" or "walls" message; each step of the loop is one
//                                         // small GPU upload, so the caller may yield between steps
//   live.finish(map);                     // after the last part: throws when a part is missing or the GPU refused one
//   const at = live.draw(map, { width, height, u0, v0, u1, v1, tone });   // paints width by height device pixels of live.canvas;
//                                         // `tone` ({ lo, hi }) replaces the map's own tone range, so a neighbouring map can be toned like this one
//   live.calmReach(map, cellsPerPixel);   // how many cells in from the map's edge the contour lines are still bent by the edge, for a
//                                         // draw at that many grid cells per device pixel
//   live.close(map);                      // frees the map's GPU resources (also for a map that never finished)
//
// The heights keep their mip levels from the second on: the shader never reads the grid's own level, because
// draw() keeps its levels at SHAPE_LOD and above.
//
// u and v are fractions of the map's sheet, from its west edge eastwards and from its north edge southwards, so
// the rectangle (u0, v0)-(u1, v1) is what appears in the width by height pixels. The canvas only grows, so it is
// often larger than the draw: the picture is the rectangle `at` ({ x, y, width, height }) of live.canvas, which the
// caller copies into its own canvas (drawImage with a source rectangle) at whole device pixels. draw throws when
// the size is not a whole number of pixels or does not fit the GPU's drawing buffer. live.lost() is true once the context is gone; every
// map is then unusable and the caller draws what it drew before. Needs no extension: heights and depths are
// 16-bit integer textures filtered in the shader (bicubic), the blurred fields are 32-bit floats read with
// texelFetch, the roofs are drawn into the canvas's own multisampled buffer.
import { GROUND, ROOF, WALL_LINE } from "./live-shaders.js";

const SHAPE_LOD = 1.0;
const CALM_LOD = 2.3;
const CALM_REACH = 3;
const FINE_FROM = 0.3;
const FINE_FULL = 0.15;
const WALL_HALF = 0.75;
const WALL_CASING = 1.1;
const EMPHASIS_FROM = 0.85;
const EMPHASIS_FULL = 0.1;
const SLICE_BYTES = 1 << 18;

function programOf(gl, sources) {
  const p = gl.createProgram();
  const shaders = [];
  for (const [type, source] of [[gl.VERTEX_SHADER, sources.vertex], [gl.FRAGMENT_SHADER, sources.fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(p, shader);
    shaders.push(shader);
  }
  gl.linkProgram(p);
  return { p, shaders, u: {} };
}

function finishProgram(gl, prog) {
  try {
    for (const shader of prog.shaders) if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || "a shader did not compile");
    if (!gl.getProgramParameter(prog.p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog.p) || "a program did not link");
    for (let i = 0; i < gl.getProgramParameter(prog.p, gl.ACTIVE_UNIFORMS); i++) {
      const name = gl.getActiveUniform(prog.p, i).name;
      prog.u[name] = gl.getUniformLocation(prog.p, name);
    }
  } finally {
    for (const shader of prog.shaders) gl.deleteShader(shader);
  }
}

function* bands(total, bytesPerRow) {
  const per = Math.max(1, Math.floor(SLICE_BYTES / bytesPerRow));
  for (let y = 0; y < total; y += per) yield [y, Math.min(per, total - y)];
}

const smooth = (t) => {
  const x = Math.min(Math.max(t, 0), 1);
  return x * x * (3 - 2 * x);
};

/** The WebGL2 renderer, or null when this WebView cannot make one. */
export function createLive() {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, depth: true, powerPreference: "high-performance", preserveDrawingBuffer: false });
  if (!gl) return null;
  let lost = false;
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
  });
  const gone = () => lost || gl.isContextLost();
  const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const maxDraw = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));
  const made = [GROUND, ROOF, WALL_LINE].map((sources) => programOf(gl, sources));
  let ground, roof, wall;
  let broken = false;

  async function settled(signal) {
    const sync = gone() ? null : gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) throw new Error("the WebGL context is lost");
    gl.flush();
    try {
      while (gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.SIGNALED) {
        if (gone()) throw new Error("the WebGL context is lost");
        if (signal?.aborted) throw new DOMException("the map is no longer wanted", "AbortError");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
    } finally {
      gl.deleteSync(sync);
    }
  }

  async function compiled() {
    try {
      await settled();
      const parallel = gl.getExtension("KHR_parallel_shader_compile");
      if (parallel) while (!gone() && !made.every((prog) => gl.getProgramParameter(prog.p, parallel.COMPLETION_STATUS_KHR))) await new Promise((resolve) => setTimeout(resolve, 2));
      for (const prog of made) finishProgram(gl, prog);
      [ground, roof, wall] = made;
    } catch (e) {
      broken = !gone();
      for (const { p } of made) gl.deleteProgram(p);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      throw e;
    }
  }
  const ready = compiled();
  ready.catch(() => {});

  function texture(levels, format) {
    if (Math.max(levels[0].columns, levels[0].rows) > maxTexture) throw new Error(`a grid of ${levels[0].columns} by ${levels[0].rows} does not fit the GPU's ${maxTexture} texels`);
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, levels.length, format, levels[0].columns, levels[0].rows);
    const mips = levels.length > 1 ? gl.NEAREST_MIPMAP_NEAREST : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return t;
  }

  function begin(head) {
    if (!ground) throw new Error("the shaders are not ready");
    if (gone()) throw new Error("the WebGL context is lost");
    for (let i = 0; i < 16 && gl.getError() !== gl.NO_ERROR; i++);
    const { blur } = head;
    const map = {
      frame: head.frame,
      ground: head.ground,
      tone: head.tone,
      anyWater: head.anyWater,
      levels: head.heights.length + 1,
      blurGrid: [blur.columns, blur.rows, blur.block],
      heights: null,
      depths: null,
      blur: null,
      roof: null,
      wall: null,
      expect: head.heights.length + head.depths.length + 1 + (head.roofs ? 2 : 0),
      got: 0,
    };
    try {
      map.heights = texture(head.heights, gl.R16UI);
      map.depths = texture(head.depths, gl.R16UI);
      if (Math.max(blur.columns, blur.rows) > maxTexture) throw new Error("the blurred fields do not fit the GPU");
      map.blur = texture([blur], gl.RG32F);
      gl.bindTexture(gl.TEXTURE_2D, null);
    } catch (e) {
      release(map);
      throw e;
    }
    return map;
  }

  function* upload(map, part) {
    if (gone()) throw new Error("the WebGL context is lost");
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (part.type === "level") {
      if (part.target !== "heights" && part.target !== "depths") throw new Error("an unknown texture");
      if (part.data.length !== part.columns * part.rows) throw new Error("a level does not match its size");
      for (const [y, n] of bands(part.rows, part.columns * 2)) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, map[part.target]);
        gl.texSubImage2D(gl.TEXTURE_2D, part.index, 0, y, part.columns, n, gl.RED_INTEGER, gl.UNSIGNED_SHORT, part.data.subarray(y * part.columns, (y + n) * part.columns));
        yield;
      }
    } else if (part.type === "blur") {
      if (part.data.length !== part.columns * part.rows * 2) throw new Error("the blurred fields do not match their size");
      for (const [y, n] of bands(part.rows, part.columns * 8)) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, map.blur);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, part.columns, n, gl.RG, gl.FLOAT, part.data.subarray(y * part.columns * 2, (y + n) * part.columns * 2));
        yield;
      }
    } else if (part.type === "roofs" || part.type === "walls") {
      const roofs = part.type === "roofs";
      if (roofs ? map.roof : !map.roof || map.wall) throw new Error("the buildings came out of order");
      const stride = roofs ? 20 : 24;
      if (part.data.length % (stride / 4) !== 0) throw new Error("the buildings do not match their size");
      const target = { vao: gl.createVertexArray(), buffer: gl.createBuffer(), count: part.data.length / (stride / 4) };
      if (roofs) {
        target.range = [part.low - 1, part.high + 1];
        map.roof = target;
      } else map.wall = target;
      gl.bindVertexArray(target.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, target.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, part.data.byteLength, gl.STATIC_DRAW);
      const attributes = roofs ? [[0, 3, 0], [1, 2, 12]] : [[0, 3, 0], [1, 3, 12]];
      for (const [loc, size, offset] of attributes) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
        if (!roofs) gl.vertexAttribDivisor(loc, 1);
      }
      gl.bindVertexArray(null);
      const step = SLICE_BYTES / 4;
      for (let at = 0; at < part.data.length; at += step) {
        gl.bindBuffer(gl.ARRAY_BUFFER, target.buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, at * 4, part.data.subarray(at, at + step));
        yield;
      }
    } else throw new Error("an unknown part");
    map.got++;
  }

  function finish(map) {
    if (gone()) throw new Error("the WebGL context is lost");
    if (map.got !== map.expect) throw new Error("the map is incomplete");
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error(`the GPU refused the map (GL error ${error})`);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return map;
  }

  function release(map) {
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    for (const t of [map.heights, map.depths, map.blur]) if (t) gl.deleteTexture(t);
    for (const part of [map.roof, map.wall]) {
      if (!part) continue;
      gl.deleteBuffer(part.buffer);
      gl.deleteVertexArray(part.vao);
    }
  }

  function common(prog, map, view) {
    const u = prog.u;
    gl.useProgram(prog.p);
    if (u.uView) gl.uniform4f(u.uView, view.col0, view.row0, view.perPixelCol, view.perPixelRow);
    if (u.uCanvas) gl.uniform2f(u.uCanvas, view.width, view.height);
    if (u.uHeightScale) gl.uniform2f(u.uHeightScale, map.ground.base, map.ground.scale);
    if (u.uTone) gl.uniform2f(u.uTone, view.tone.lo, view.tone.hi);
    if (u.uCell) gl.uniform1f(u.uCell, map.ground.cell);
    if (u.uYards) gl.uniform1f(u.uYards, view.yards);
    if (u.uBlurGrid) gl.uniform3f(u.uBlurGrid, ...map.blurGrid);
    if (u.uLods) gl.uniform3f(u.uLods, view.shapeLod, view.calmLod, view.shoreLod);
    if (u.uTop) gl.uniform1i(u.uTop, map.anyWater ? 1 : 0);
    if (u.uFine) gl.uniform1f(u.uFine, view.fine);
    if (u.uEmph) gl.uniform1f(u.uEmph, view.emph);
    if (u.uHeights) gl.uniform1i(u.uHeights, 0);
    if (u.uDepths) gl.uniform1i(u.uDepths, 1);
    if (u.uBlur) gl.uniform1i(u.uBlur, 2);
  }

  function draw(map, rect) {
    if (gone()) throw new Error("the WebGL context is lost");
    const { width, height } = rect;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > maxDraw || height > maxDraw) throw new Error(`a draw of ${width} by ${height} does not fit the GPU`);
    if (canvas.width < width) canvas.width = width;
    if (canvas.height < height) canvas.height = height;
    if (gl.drawingBufferWidth < width || gl.drawingBufferHeight < height) throw new Error(`the GPU gave a drawing buffer of ${gl.drawingBufferWidth} by ${gl.drawingBufferHeight}, not ${width} by ${height}`);
    const f = map.frame;
    const g = map.ground;
    const cols = (f.yWest - f.yEast) / g.cell;
    const rows = (f.xNorth - f.xSouth) / g.cell;
    const colWest = (g.originY - f.yWest) / g.cell;
    const rowNorth = (g.originX - f.xNorth) / g.cell;
    const perPixelCol = ((rect.u1 - rect.u0) * cols) / width;
    const perPixelRow = ((rect.v1 - rect.v0) * rows) / height;
    const footprint = Math.max(perPixelCol, perPixelRow, 1e-6);
    const top = map.levels - 1;
    const lod = Math.log2(footprint);
    const yards = footprint * g.cell;
    const view = {
      width,
      height,
      tone: rect.tone ?? map.tone,
      col0: colWest + rect.u0 * cols,
      row0: rowNorth + rect.v0 * rows,
      perPixelCol,
      perPixelRow,
      yards,
      shapeLod: Math.min(Math.max(SHAPE_LOD, lod), top - 1),
      calmLod: Math.min(Math.max(CALM_LOD, lod + 1.5), top - 1),
      shoreLod: Math.min(Math.max(0, lod), top - 1),
      fine: Math.min(Math.max((FINE_FROM - yards) / (FINE_FROM - FINE_FULL), 0), 1),
      emph: smooth(Math.log(EMPHASIS_FROM / yards) / Math.log(EMPHASIS_FROM / EMPHASIS_FULL)),
    };
    gl.viewport(0, 0, width, height);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, map.heights);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, map.depths);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, map.blur);
    common(ground, map, view);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (map.roof) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      common(roof, map, view);
      gl.uniform2f(roof.u.uRange, ...map.roof.range);
      gl.bindVertexArray(map.roof.vao);
      gl.drawArrays(gl.TRIANGLES, 0, map.roof.count);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      common(wall, map, view);
      gl.uniform2f(wall.u.uRange, ...map.roof.range);
      gl.bindVertexArray(map.wall.vao);
      const width = WALL_HALF + 0.3 * view.emph;
      if (view.emph > 0) {
        gl.uniform1f(wall.u.uHalf, width + WALL_CASING * view.emph);
        gl.uniform4f(wall.u.uTint, 0.012, 0.016, 0.03, 0.8 * view.emph);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, map.wall.count);
      }
      gl.uniform1f(wall.u.uHalf, width);
      gl.uniform4f(wall.u.uTint, 0.78 + 0.12 * view.emph, 0.82 + 0.11 * view.emph, 0.92 + 0.08 * view.emph, 0.3 + 0.65 * view.emph);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, map.wall.count);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    gl.bindVertexArray(null);
    return { x: 0, y: gl.drawingBufferHeight - height, width, height };
  }

  function calmReach(map, cellsPerPixel) {
    const calm = Math.min(Math.max(CALM_LOD, Math.log2(Math.max(cellsPerPixel, 1e-6)) + 1.5), map.levels - 2);
    return CALM_REACH * 2 ** Math.ceil(calm);
  }

  function close(map) {
    if (!gone()) release(map);
  }

  return { canvas, gl, ready, begin, upload, finish, draw, calmReach, close, lost: gone, broken: () => broken, settled };
}
