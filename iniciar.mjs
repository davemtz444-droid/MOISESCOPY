// Arranca STEMLAB completo en local: node iniciar.mjs
// Comprueba los requisitos, instala lo que falte y lanza la API, el motor y la web.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const windows = process.platform === "win32";
const mac = process.platform === "darwin";
const API = "http://127.0.0.1:8000";
const WEB = "http://localhost:5173";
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

function launch(name, folder, command, args) {
  const child = spawn(command, args, options(folder, command));
  children.push(child);
  child.on("error", (error) => fail(`No se pudo arrancar ${name}: ${error.message}`));
  child.on("exit", () => {
    if (!stopping) fail(`${name} se detuvo. El motivo aparece justo encima.`);
  });
}

function checkPort(port) {
  return new Promise((done) => {
    const server = createServer();
    server.once("error", () => fail(`El puerto ${port} está ocupado. ¿STEMLAB ya está abierto?`));
    server.listen(port, "127.0.0.1", () => server.close(done));
  });
}

async function waitFor(url, name) {
  for (let i = 0; i < 120; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) return;
    await new Promise((done) => setTimeout(done, 500));
  }
  fail(`${name} no respondió en un minuto.`);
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

await checkPort(8000);
await checkPort(5173);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop(0));

install("Preparando la API", "backend", "uv", ["sync", "--no-dev"]);
install("Preparando el motor (la primera vez descarga varios GB)", "worker", "uv", ["sync", "--no-dev"]);
if (!existsSync(join(root, "frontend", "node_modules")))
  install("Preparando la web", "frontend", "npm", ["ci"]);
if (!existsSync(join(root, "worker", ".env")))
  copyFileSync(join(root, "worker", ".env.example"), join(root, "worker", ".env"));

console.log("\n> Arrancando");
launch("La API", "backend", "uv", [
  "run", "--no-sync", "uvicorn", "stemlab_api.main:create_app", "--factory", "--port", "8000", "--no-access-log",
]);
await waitFor(`${API}/healthz`, "La API");
launch("El motor", "worker", "uv", ["run", "--no-sync", "stemlab-worker"]);
// Sin pasar por npm, que no reenvía la señal de cierre.
launch("La web", "frontend", process.execPath, [
  join("node_modules", "vite", "bin", "vite.js"), "--port", "5173", "--strictPort",
]);
await waitFor(WEB, "La web");
console.log(`\nSTEMLAB está listo: abre ${WEB}\nPara cerrarlo, pulsa Ctrl+C aquí.\n`);
