import { Config } from "@remotion/cli/config";

Config.setEntryPoint("src/index.ts");
Config.setVideoImageFormat("jpeg");
Config.setJpegQuality(95);
Config.setCodec("h264");
Config.setCrf(16);
Config.setPixelFormat("yuv420p");
// No soundtrack: there is no licensed music, and the video is made to work muted.
Config.setMuted(true);
Config.setOverwriteOutput(true);
