/** The repository the app is built from. Becomes https://github.com/sinedied/zoon at the public release. */
export const REPO_URL = "https://github.com/sinedied/zoon-private";

/** The build's name: its short commit, `-dev` unless built in GitHub Actions, or just `dev` without git. */
export const APP_BUILD = __APP_COMMIT__ ? `${__APP_COMMIT__.slice(0, 7)}${__APP_DEV__ ? "-dev" : ""}` : "dev";

/** The build's commit on GitHub, empty without git. */
export const COMMIT_URL = __APP_COMMIT__ ? `${REPO_URL}/commit/${__APP_COMMIT__}` : "";

/** What backups record as the app that made them. */
export const APP_ID = `zoon ${APP_BUILD}`;
