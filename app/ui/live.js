// The live Survey renderer: draws the Survey look of one map from its detail file (detail.js) with WebGL2, for any
// view rectangle at the canvas's device pixels. Plain ES module, no dependencies.
//
//   const live = createLive();            // null when the WebView has no WebGL2
//   const map = live.open(detail);        // uploads one map's textures and mesh; throws, with nothing left on the GPU, when the
//                                         // grid is larger than the GPU's textures, the GPU runs out of memory or the context is lost
//   const at = live.draw(map, { width, height, u0, v0, u1, v1 });   // paints width by height device pixels of live.canvas
//   live.close(map);                      // frees the map's GPU resources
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
import { blurFields, levelsOf, roofMesh, signedDepth, toneRange, wallEdges } from "./live-prep.js";

const SHAPE_LOD = 1.0;
const CALM_LOD = 2.3;
const FINE_FROM = 0.3;
const FINE_FULL = 0.15;
const WALL_HALF = 0.75;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(log || "a shader did not compile");
  }
  return shader;
}

function program(gl, sources) {
  const p = gl.createProgram();
  const shaders = [];
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, sources.vertex], [gl.FRAGMENT_SHADER, sources.fragment]]) {
      shaders.push(compile(gl, type, source));
      gl.attachShader(p, shaders.at(-1));
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "a program did not link");
    const uniforms = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
      const name = gl.getActiveUniform(p, i).name;
      uniforms[name] = gl.getUniformLocation(p, name);
    }
    return { p, u: uniforms };
  } catch (e) {
    gl.deleteProgram(p);
    throw e;
  } finally {
    for (const shader of shaders) gl.deleteShader(shader);
  }
}

function integerTexture(gl, levels, limit) {
  if (Math.max(levels[0].columns, levels[0].rows) > limit) throw new Error(`a grid of ${levels[0].columns} by ${levels[0].rows} does not fit the GPU's ${limit} texels`);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, levels.length, gl.R16UI, levels[0].columns, levels[0].rows);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  levels.forEach((l, i) => gl.texSubImage2D(gl.TEXTURE_2D, i, 0, 0, l.columns, l.rows, gl.RED_INTEGER, gl.UNSIGNED_SHORT, l.data));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return texture;
}

function buffer(gl, data) {
  const b = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  return b;
}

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
  const made = [];
  let ground, roof, wall;
  try {
    for (const sources of [GROUND, ROOF, WALL_LINE]) made.push(program(gl, sources));
    [ground, roof, wall] = made;
  } catch (e) {
    for (const { p } of made) gl.deleteProgram(p);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    throw e;
  }

  function open(detail) {
    if (gone()) throw new Error("the WebGL context is lost");
    for (let i = 0; i < 16 && gl.getError() !== gl.NO_ERROR; i++);
    const map = { heights: null, depths: null, blur: null, roof: null, wall: null };
    try {
      fill(map, detail);
      const error = gl.getError();
      if (error !== gl.NO_ERROR) throw new Error(`the GPU refused the map (GL error ${error})`);
    } catch (e) {
      release(map);
      throw e;
    }
    return map;
  }

  function fill(map, detail) {
    const g = detail.ground;
    if (g.columns * g.rows !== g.values.length || detail.water.columns !== g.columns || detail.water.rows !== g.rows) throw new Error("the grids do not match");
    const heights = levelsOf(g.values, g.columns, g.rows);
    if (heights.length < 3) throw new Error("the map is too small to draw");
    let anyWater = false;
    for (let i = 0; i < detail.water.values.length && !anyWater; i++) anyWater = detail.water.values[i] !== 0;
    const depths = anyWater ? levelsOf(signedDepth(g, detail.water), g.columns, g.rows) : [{ columns: 1, rows: 1, data: new Uint16Array(1) }];
    const tone = toneRange(g, detail.water);
    const blur = blurFields(g, detail.buildings);
    const roofs = detail.buildings.triangles ? roofMesh(detail.buildings, g) : null;
    const walls = roofs ? wallEdges(detail.buildings, g) : null;
    Object.assign(map, { frame: detail.frame, ground: g, tone, anyWater, levels: heights.length, bytes: 0, parts: {} });
    const stored = heights.slice(1);
    map.heights = integerTexture(gl, stored, maxTexture);
    map.depths = integerTexture(gl, depths, maxTexture);
    if (Math.max(blur.columns, blur.rows) > maxTexture) throw new Error("the blurred fields do not fit the GPU");
    map.blur = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, map.blur);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32F, blur.columns, blur.rows);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, blur.columns, blur.rows, gl.RG, gl.FLOAT, blur.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    map.blurGrid = [blur.columns, blur.rows, blur.block];
    const bytesOf = (levels) => levels.reduce((n, l) => n + l.data.byteLength, 0);
    map.parts = { heights: bytesOf(stored), depths: bytesOf(depths), blur: blur.data.byteLength, roofs: roofs ? roofs.data.byteLength : 0, walls: walls ? walls.byteLength : 0 };
    map.bytes = Object.values(map.parts).reduce((a, b) => a + b, 0);
    if (roofs) {
      map.roof = { vao: gl.createVertexArray(), buffer: null, count: roofs.data.length / 5, range: [roofs.low - 1, roofs.high + 1] };
      map.roof.buffer = buffer(gl, roofs.data);
      gl.bindVertexArray(map.roof.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, map.roof.buffer);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
      map.wall = { vao: gl.createVertexArray(), buffer: null, count: walls.length / 6 };
      map.wall.buffer = buffer(gl, walls);
      gl.bindVertexArray(map.wall.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, map.wall.buffer);
      for (const [loc, offset] of [[0, 0], [1, 12]]) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 24, offset);
        gl.vertexAttribDivisor(loc, 1);
      }
      gl.bindVertexArray(null);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  function release(map) {
    gl.bindVertexArray(null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    for (const t of [map.heights, map.depths, map.blur]) if (t) gl.deleteTexture(t);
    for (const part of [map.roof, map.wall]) {
      if (!part) continue;
      if (part.buffer) gl.deleteBuffer(part.buffer);
      gl.deleteVertexArray(part.vao);
    }
  }

  function common(prog, map, view) {
    const u = prog.u;
    gl.useProgram(prog.p);
    if (u.uView) gl.uniform4f(u.uView, view.col0, view.row0, view.perPixelCol, view.perPixelRow);
    if (u.uCanvas) gl.uniform2f(u.uCanvas, view.width, view.height);
    if (u.uHeightScale) gl.uniform2f(u.uHeightScale, map.ground.base, map.ground.scale);
    if (u.uTone) gl.uniform2f(u.uTone, map.tone.lo, map.tone.hi);
    if (u.uCell) gl.uniform1f(u.uCell, map.ground.cell);
    if (u.uYards) gl.uniform1f(u.uYards, view.yards);
    if (u.uBlurGrid) gl.uniform3f(u.uBlurGrid, ...map.blurGrid);
    if (u.uLods) gl.uniform3f(u.uLods, view.shapeLod, view.calmLod, view.shoreLod);
    if (u.uTop) gl.uniform1i(u.uTop, map.anyWater ? 1 : 0);
    if (u.uFine) gl.uniform1f(u.uFine, view.fine);
    if (u.uHalf) gl.uniform1f(u.uHalf, WALL_HALF);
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
      col0: colWest + rect.u0 * cols,
      row0: rowNorth + rect.v0 * rows,
      perPixelCol,
      perPixelRow,
      yards,
      shapeLod: Math.min(Math.max(SHAPE_LOD, lod), top - 1),
      calmLod: Math.min(Math.max(CALM_LOD, lod + 1.5), top - 1),
      shoreLod: Math.min(Math.max(0, lod), top - 1),
      fine: Math.min(Math.max((FINE_FROM - yards) / (FINE_FROM - FINE_FULL), 0), 1),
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
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, map.wall.count);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    gl.bindVertexArray(null);
    return { x: 0, y: gl.drawingBufferHeight - height, width, height };
  }

  function close(map) {
    if (!gone()) release(map);
  }

  return { canvas, gl, open, draw, close, lost: gone };
}
