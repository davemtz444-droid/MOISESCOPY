// Arranca STEMLAB completo en local: node iniciar.mjs
// Con --medir, busca la configuración más rápida para este equipo y termina.
// Comprueba los requisitos, instala lo que falte y lanza la API, el motor y la web.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, openSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const children = [];
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode !== null) continue;
    // En Windows, kill() deja vivos a los procesos que lanzan uv y npm.
    if (windows) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
    else child.kill("SIGTERM");
  }
  process.exitCode = code;
}

function fail(message) {
  console.error(`\n${message}\n`);
  stop(1);
  process.exit(1);
}

const options = (folder, command) => ({
  cwd: join(root, folder),
  stdio: "inherit",
  // En Windows npm es un .cmd y solo se puede lanzar con shell. Los argumentos son fijos.
  shell: windows && command === "npm",
});

function install(label, folder, command, args) {
  console.log(`\n> ${label}`);
  if (spawnSync(command, args, options(folder, command)).status !== 0)
    fail(`Falló este paso: ${label}. El motivo aparece justo encima.`);
}

// Los servicios escriben en un archivo y no en la ventana: en Windows, hacer clic en ella
// congela a los programas que escriben ahí.
const LOG = join(root, "stemlab.log");
let log;

function tail() {
  return readFileSync(LOG, "utf8").trimEnd().split("\n").slice(-25).join("\n");
}

function launch(name, folder, command, args) {
  const child = spawn(command, args, {
    cwd: join(root, folder),
    stdio: ["ignore", log, log],
    env: { ...process.env, PYTHONUTF8: "1" },
  });
  children.push(child);
  child.on("error", (error) => fail(`No se pudo arrancar ${name}: ${error.message}`));
  child.on("exit", (code, signal) => {
    if (!stopping) fail(`${tail()}\n\n${name} se detuvo (código ${code ?? signal}). Registro: ${LOG}`);
  });
}

function isFree(port, host) {
  return new Promise((done) => {
    const server = createServer();
    // Sin IPv6 en el equipo no hay nada que comprobar en ::1.
    server.once("error", ({ code }) => done(code === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT"));
    server.listen(port, host, () => server.close(() => done(true)));
  });
}

/** El primer puerto libre desde el preferido: otro proyecto puede estar usando ese. */
async function findPort(preferred) {
  for (let port = preferred; port < preferred + 50; port++)
    if ((await isFree(port, "127.0.0.1")) && (await isFree(port, "::1"))) return port;
  fail(`No hay puertos libres entre ${preferred} y ${preferred + 49}.`);
}

async function waitFor(url, name) {
  for (let i = 0; i < 120; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) return;
    await new Promise((done) => setTimeout(done, 500));
  }
  fail(`${tail()}\n\n${name} no respondió en un minuto. Registro: ${LOG}`);
}

if (Number(process.versions.node.split(".")[0]) < 22)
  fail(`Hace falta Node.js 22 o posterior; tienes ${process.versions.node}. https://nodejs.org`);

const hints = {
  uv: "uv: https://docs.astral.sh/uv/getting-started/installation/",
  ffmpeg: `FFmpeg: ${windows ? "winget install Gyan.FFmpeg" : mac ? "brew install ffmpeg" : "sudo apt install ffmpeg"}`,
};
const missing = Object.entries({ uv: "--version", ffmpeg: "-version" })
  .filter(([tool, flag]) => spawnSync(tool, [flag]).status !== 0)
  .map(([tool]) => `  - ${hints[tool]}`);
if (missing.length)
  fail(`Falta instalar:\n${missing.join("\n")}\nDespués abre una terminal nueva y repite.`);
if (mac && process.arch !== "arm64")
  fail("El motor necesita un Mac con Apple Silicon (M1 o posterior): PyTorch ya no admite Intel.");

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop(0));

install("Preparando la API", "backend", "uv", ["sync", "--no-dev"]);
install("Preparando el motor (la primera vez descarga varios GB)", "worker", "uv", ["sync", "--no-dev"]);
// npm deja aquí constancia de lo instalado: si una actualización trae piezas nuevas, es más antiguo.
const installed = join(root, "frontend", "node_modules", ".package-lock.json");
const wanted = join(root, "frontend", "package-lock.json");
if (!existsSync(installed) || statSync(installed).mtimeMs < statSync(wanted).mtimeMs)
  install("Preparando la web", "frontend", "npm", ["ci"]);
if (!existsSync(join(root, "worker", ".env")))
  copyFileSync(join(root, "worker", ".env.example"), join(root, "worker", ".env"));

if (process.argv.includes("--medir")) {
  install("Midiendo la velocidad", "worker", "uv", ["run", "--no-sync", "stemlab-measure"]);
  process.exit(0);
}

console.log("\n> Arrancando");
log = openSync(LOG, "w");
const apiPort = await findPort(8000);
const webPort = await findPort(5173);
const API = `http://127.0.0.1:${apiPort}`;
const WEB = `http://localhost:${webPort}`;
process.env.STEMLAB_API_URL = API; // La web reenvía /v1 a esta dirección.
launch("La API", "backend", "uv", [
  "run", "--no-sync", "uvicorn", "stemlab_api.main:create_app", "--factory", "--port", String(apiPort), "--no-access-log",
]);
await waitFor(`${API}/healthz`, "La API");
launch("El motor", "worker", "uv", ["run", "--no-sync", "stemlab-worker"]);
// Sin pasar por npm, que no reenvía la señal de cierre.
launch("La web", "frontend", process.execPath, [
  join("node_modules", "vite", "bin", "vite.js"), "--port", String(webPort), "--strictPort",
]);
await waitFor(WEB, "La web");
console.log(`\nSTEMLAB está listo: abre ${WEB}\nPara cerrarlo, pulsa Ctrl+C aquí. Si algo falla, el detalle está en ${LOG}\n`);
