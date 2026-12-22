const MONTHS =
  "January February March April May June July August September October November December".split(
    " ",
  );

const [year, month, day] = (process.argv[2] ?? "").split("-").map(Number);
const name = MONTHS[month];
if (name === undefined) {
  console.error(`no month ${month}`);
  process.exitCode = 1;
} else {
  console.log(`${day} ${name} ${year}`);
}
