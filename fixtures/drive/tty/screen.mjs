// The scratch full-screen program of the drive-tty feature: it shows its size and the last key, and
// leaves with q and exit code 4.
const { stdin, stdout } = process;
const KEYS = { "\x1bOA": "up", "\x1bOB": "down", "\x1b[A": "up, normal mode" };
let last = "none";
const draw = () => {
  stdout.write(`\x1b[H\x1b[2Jsize ${stdout.columns}x${stdout.rows}\r\nkey ${last}`);
};

stdin.setRawMode(true);
stdin.setEncoding("utf8");
stdout.write("\x1b[?1049h\x1b[?1h");
draw();
stdout.on("resize", draw);
stdin.on("data", (key) => {
  if (key === "q") {
    stdout.write("\x1b[?1l\x1b[?1049l");
    process.exit(4);
  }
  last = KEYS[key] ?? JSON.stringify(key);
  draw();
});
