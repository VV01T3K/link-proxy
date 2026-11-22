import { Runtime } from "foldkit";
import { ApiClientLive } from "./client.ts";
import { flags } from "./command.ts";
import { Message } from "./message.ts";
import { Flags, Model } from "./model.ts";
import { init, update } from "./update.ts";
import { view } from "./view.ts";
import "./style.css";

const application = Runtime.makeApplication({
  Model,
  Flags,
  init,
  update,
  view,
  resources: ApiClientLive,
  container: document.getElementById("root"),
  devTools: { Message },
});

Runtime.run(application, { flags });
