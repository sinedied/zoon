/**
 * Dev only: gives the probe identity a sample (dev/engines/test/sample_probe): a sound file as an OP-Z synth pack on
 * sample plug 62999, on the installed `host_probe`, or takes it away. The slot picker places it as any plug on the
 * OP-Z.
 */

import {
  type CatalogEntry,
  diskSampleName,
  engineSamplePath,
  newSynthSample,
  packSynth,
  SAMPLE_PLUG_IDS,
  SYNTH_MAX_FRAMES,
} from "@zoon/core";
import { decodeSampleFile } from "../audio/sample-decode.ts";
import { bundleFromCatalog } from "../services/catalog.ts";
import type { AppController } from "../state/app.ts";
import { sendStage, settingsStage, WEIGHT } from "../state/progress.ts";

const PROBE_LABEL = "test engine sample_probe";

/** The dev catalog's sample_probe build, when it is the newest build of the probe identity. */
export function probeEntry(catalog: readonly CatalogEntry[]): CatalogEntry | undefined {
  return catalog.find((e) => e.label === PROBE_LABEL);
}

/** The probe's sample plug on the OP-Z, as last read. */
export function probeSample(app: AppController) {
  return app.state.device?.settings.plugsFile.plugs.find((p) => p.id === SAMPLE_PLUG_IDS.probe);
}

export async function addProbeSample(app: AppController, file: File): Promise<boolean> {
  const opz = app.opz;
  if (!opz || app.busy) return false;
  const job = app.startJob("install", "adding a sample", "reading the file…");
  return app.exclusive(async () => {
    try {
      const entry = probeEntry(app.catalog);
      if (!entry) {
        throw new Error(
          "No sample_probe build is offered: run npm run opz -- build dev/engines/test/sample_probe (the newest build of the probe identity wins).",
        );
      }
      const bundle = bundleFromCatalog(entry);
      const decoded = await decodeSampleFile(file);
      const data = packSynth(newSynthSample(decoded.name, decoded.pcm));
      const sample = {
        plugId: SAMPLE_PLUG_IDS.probe,
        name: `host_probe ${decoded.name}`,
        path: engineSamplePath(diskSampleName(decoded.name, data)),
        data,
      };
      const onProgress = app.track(job.id, [
        settingsStage(),
        sendStage("samples", WEIGHT.packMegabyte * Math.max(0.05, data.byteLength / 1e6)),
        settingsStage("verify"),
        settingsStage(),
      ]);
      const { installed } = await opz.installEngineSamples(bundle, [sample], { onProgress });
      await app.readNow(onProgress);
      const notes = decoded.pcm.length > SYNTH_MAX_FRAMES ? [`The pack holds the first 6 s of ${file.name}.`] : [];
      app.finishJob(
        job.id,
        installed.length ? `${sample.path} added as plug ${sample.plugId}` : "host_probe already has this sample",
        { notes },
      );
      return true;
    } catch (e) {
      app.failJob(job.id, e);
      await app.readNow().catch(() => {});
      return false;
    }
  });
}

export async function removeProbeSample(app: AppController): Promise<boolean> {
  const opz = app.opz;
  if (!opz || app.busy) return false;
  const job = app.startJob("install", "removing the sample", "reading the slot map…");
  return app.exclusive(async () => {
    try {
      const onProgress = app.track(job.id, [settingsStage(), settingsStage("verify"), settingsStage()]);
      const removed = await opz.removeEngineSamples([SAMPLE_PLUG_IDS.probe], { onProgress });
      await app.readNow(onProgress);
      app.finishJob(
        job.id,
        removed.length ? `plug ${SAMPLE_PLUG_IDS.probe} and its pack removed` : "no sample to remove",
      );
      return true;
    } catch (e) {
      app.failJob(job.id, e);
      await app.readNow().catch(() => {});
      return false;
    }
  });
}
