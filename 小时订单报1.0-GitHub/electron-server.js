const childProcess = require("child_process");
const originalSpawn = childProcess.spawn;

childProcess.spawn = function patchedSpawn(file, args, options) {
  const command = String(file || "").toLowerCase();
  const joinedArgs = Array.isArray(args) ? args.join(" ").toLowerCase() : "";
  if (process.env.HOUR_ORDER_DESKTOP === "1" && command.endsWith("cmd") && joinedArgs.includes("start")) {
    return {
      on() { return this; },
      once() { return this; },
      kill() {},
      pid: 0
    };
  }
  return originalSpawn.apply(this, arguments);
};

require("./src/server.js");
