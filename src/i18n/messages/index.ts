/** All the messages, by area (each file: key → {en, pt, es, zh}). */
import commonMsgs from "./common.js";
import skillsMsgs from "./skills.js";
import remotionSeqMsgs from "./remotion-seq.js";
import animImportMsgs from "./anim-import.js";
import remotionMsgs from "./remotion.js";
import miscMsgs from "./misc.js";
import oauthPageMsgs from "./oauthPage.js";
import drivePickerMsgs from "./drivePicker.js";
import startMsgs from "./start.js";
import desktopMsgs from "./desktop.js";
import renderSrvMsgs from "./renderSrv.js";
import hfEditMsgs from "./hfEdit.js";
import gpuMsgs from "./gpu.js";
import projectIoMsgs from "./projectIo.js";
import proxyMsgs from "./proxy.js";
import encodersMsgs from "./encoders.js";
import hfMsgs from "./hf.js";
import transcriptCoreMsgs from "./transcriptCore.js";
import timelineCoreMsgs from "./timelineCore.js";
import editMsgs from "./edit.js";
import captionsMsgs from "./captions.js";
import exportPlanMsgs from "./exportPlan.js";
import seqSrvMsgs from "./seqSrv.js";
import unzipMsgs from "./unzip.js";
import exportSrvMsgs from "./exportSrv.js";
import analysisMsgs from "./analysis.js";
import elevenMsgs from "./eleven.js";
import voiceMsgs from "./voice.js";
import whisperMsgs from "./whisper.js";
import cutoutMsgs from "./cutout.js";
import reframeMsgs from "./reframe.js";
import visualLogMsgs from "./visualLog.js";
import scriptMsgs from "./script.js";
import transcribeSrvMsgs from "./transcribeSrv.js";
import claudeCodeMsgs from "./claudeCode.js";
import acpMsgs from "./acp.js";
import settingsSrvMsgs from "./settingsSrv.js";
import serverMsgs from "./server.js";
import agentsSrvMsgs from "./agentsSrv.js";
import chatSrvMsgs from "./chatSrv.js";
import drivePageMsgs from "./drivePage.js";
import topMsgs from "./top.js";
import sequenceMsgs from "./sequence.js";
import inspectorMsgs from "./inspector.js";
import transcriptionMsgs from "./transcription.js";
import timelineMsgs from "./timeline.js";
import shortcutsMsgs from "./shortcuts.js";
import codeEditorMsgs from "./codeEditor.js";
import codeViewMsgs from "./codeView.js";
import onboardingMsgs from "./onboarding.js";
import driveMsgs from "./drive.js";
import settingsMsgs from "./settings.js";
import renderMsgs from "./render.js";
import exportMsgs from "./export.js";
import catMsgs from "./cat.js";
import libraryMsgs from "./library.js";
import musicMsgs from "./music.js";
import recursosMsgs from "./recursos.js";
import captionStyleMsgs from "./captionStyle.js";
import agentsMsgs from "./agents.js";
import filebrowserMsgs from "./filebrowser.js";
import engineMsgs from "./engine.js";
import aboutMsgs from "./about.js";
import mainMsgs from "./main.js";
import apiMsgs from "./api.js";
import chatMsgs from "./chat.js";
import textShellMsgs from "./textShell.js";
import textTimelineMsgs from "./textTimeline.js";
import scriptViewMsgs from "./scriptView.js";
import aiBusyMsgs from "./aiBusy.js";
import textStartMsgs from "./textStart.js";
import textCutsMsgs from "./textCuts.js";
import textCaptionsMsgs from "./textCaptions.js";
import textMoreMsgs from "./textMore.js";
import textAiMsgs from "./textAi.js";
import ttsMsgs from "./tts.js";
import importingMsgs from "./importing.js";
import assistToolsMsgs from "./assistTools.js";
import colorMsgs from "./color.js";
import autoEditMsgs from "./autoEdit.js";
import footageMsgs from "./footage.js";
import animGuideMsgs from "./animGuide.js";
import footageUiMsgs from "./footageUi.js";
import meaningMsgs from "./meaning.js";
import screenTextMsgs from "./screenText.js";
import externalMcpMsgs from "./externalMcp.js";
import multicamMsgs from "./multicam.js";
import soundsMsgs from "./sounds.js";
import memoryMsgs from "./memory.js";
import markupMsgs from "./markup.js";
import editDigestMsgs from "./editDigest.js";
import journeyMsgs from "./journey.js";
import journeyUiMsgs from "./journeyUi.js";
import appUpdateMsgs from "./appUpdate.js";

export const MESSAGES = {
  ...commonMsgs,
  ...skillsMsgs,
  ...remotionSeqMsgs,
  ...animImportMsgs,
  ...remotionMsgs,
  ...miscMsgs,
  ...oauthPageMsgs,
  ...drivePickerMsgs,
  ...startMsgs,
  ...desktopMsgs,
  ...renderSrvMsgs,
  ...hfEditMsgs,
  ...gpuMsgs,
  ...projectIoMsgs,
  ...proxyMsgs,
  ...encodersMsgs,
  ...hfMsgs,
  ...transcriptCoreMsgs,
  ...timelineCoreMsgs,
  ...editMsgs,
  ...captionsMsgs,
  ...exportPlanMsgs,
  ...seqSrvMsgs,
  ...unzipMsgs,
  ...exportSrvMsgs,
  ...analysisMsgs,
  ...elevenMsgs,
  ...voiceMsgs,
  ...whisperMsgs,
  ...cutoutMsgs,
  ...reframeMsgs,
  ...visualLogMsgs,
  ...scriptMsgs,
  ...transcribeSrvMsgs,
  ...claudeCodeMsgs,
  ...acpMsgs,
  ...settingsSrvMsgs,
  ...serverMsgs,
  ...agentsSrvMsgs,
  ...chatSrvMsgs,
  ...drivePageMsgs,
  ...topMsgs,
  ...sequenceMsgs,
  ...inspectorMsgs,
  ...transcriptionMsgs,
  ...timelineMsgs,
  ...shortcutsMsgs,
  ...codeEditorMsgs,
  ...codeViewMsgs,
  ...onboardingMsgs,
  ...driveMsgs,
  ...settingsMsgs,
  ...renderMsgs,
  ...exportMsgs,
  ...catMsgs,
  ...libraryMsgs,
  ...musicMsgs,
  ...recursosMsgs,
  ...captionStyleMsgs,
  ...agentsMsgs,
  ...filebrowserMsgs,
  ...engineMsgs,
  ...aboutMsgs,
  ...mainMsgs,
  ...apiMsgs,
  ...chatMsgs,
  ...textShellMsgs,
  ...textTimelineMsgs,
  ...scriptViewMsgs,
  ...aiBusyMsgs,
  ...textStartMsgs,
  ...textCutsMsgs,
  ...textCaptionsMsgs,
  ...textMoreMsgs,
  ...textAiMsgs,
  ...ttsMsgs,
  ...importingMsgs,
  ...assistToolsMsgs,
  ...colorMsgs,
  ...autoEditMsgs,
  ...footageMsgs,
  ...animGuideMsgs,
  ...footageUiMsgs,
  ...meaningMsgs,
  ...screenTextMsgs,
  ...externalMcpMsgs,
  ...multicamMsgs,
  ...soundsMsgs,
  ...memoryMsgs,
  ...markupMsgs,
  ...editDigestMsgs,
  ...journeyMsgs,
  ...journeyUiMsgs,
  ...appUpdateMsgs,
};

export type MessageKey = keyof typeof MESSAGES;
/** Base of a plural message: "x.count" for "x.count.one" / "x.count.other". */
export type PluralKey = MessageKey extends infer K ? (K extends `${infer B}.other` ? B : never) : never;
