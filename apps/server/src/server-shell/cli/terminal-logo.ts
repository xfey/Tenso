// Terminal rendition of the Tenso brand in apps/web/src/assets/Tenso.svg.
const TENSO_BRAILLE_LOGO = [
  " ⢀⣤⣴⣶⣾⣿⣿⣿⣿⣿⣿⣿⣿⣿⣷⣶⡄",
  "⣴⣿⣿⠟⠛⠉⠉⣹⣿⣿⠏⠉⠉⠉⠉⠙⠋⠁",
  "⣿⣿⡇    ⣿⣿⣿",
  "⠙⠿⠛   ⢸⣿⣿⡏    ⣀⣤⣤⣤⣄  ⢀⣤⣤⡄ ⣀⣤⣤⡄    ⢠⣴⣶⠄    ⢀⣠⣤⣤⣤⡀",
  "      ⣼⣿⣿⠃  ⢠⣾⣿⡿⠛⣿⣿⡇ ⣼⣿⣿⢀⣾⣿⣿⣿⡏   ⢠⣿⣿⡟    ⣰⣿⣿⠿⠿⣿⣿⣦",
  "      ⣿⣿⣿   ⣿⣿⡟ ⣠⣿⣿⠇ ⣿⣿⣧⣿⡟⢹⣿⣿⠇  ⢠⣿⣿⣿⣿⣆  ⢰⣿⣿⡇  ⢹⣿⣿⡄",
  "     ⢸⣿⣿⡏   ⣿⣿⣿⣿⠿⠛⠁ ⣰⣿⣿⣿⡟ ⣸⣿⣿  ⣰⣿⡿⠁⠹⣿⣿⣧ ⣸⣿⣿⡇  ⣼⣿⣿",
  "     ⢸⣿⣿⡇   ⠹⣿⣿⣶⣤⣤⣶⣿⣿⣿⣿⣿  ⢿⣿⣿⣶⣾⣿⠟⣠⣶⣶⣿⣿⣿⣾⣿⢿⣿⣷⣦⣾⣿⡿⠃",
  "     ⠘⠛⠛⠁    ⠈⠙⠛⠛⠛⠛⠉ ⠙⠛⠃  ⠈⠛⠛⠛⠋  ⠙⠿⠿⠿⠟⠛⠉⠁ ⠙⠛⠛⠛⠋",
].join("\n");

export function renderTuttiTerminalLogo(
  options: {
    tty?: boolean;
    color?: boolean;
  } = {},
): string {
  return options.tty === true ? TENSO_BRAILLE_LOGO : "Tenso";
}
