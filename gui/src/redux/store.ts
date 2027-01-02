import { setShowWholeCommandSource } from "core/tools/permissions/audit/commandBoundaries";
import { setMaskSecretsSource } from "core/tools/permissions/maskSecrets";
import { builtinIsOn } from "core/tools/permissions/policy";
import {
  combineReducers,
  configureStore,
  ThunkDispatch,
  UnknownAction,
} from "@reduxjs/toolkit";
import {
  migrateApproval,
  normalizeLevels,
} from "core/tools/permissions/policy";
import { createLogger } from "redux-logger";
import {
  createMigrate,
  MigrationManifest,
  persistReducer,
  persistStore,
} from "redux-persist";
import { createFilter } from "redux-persist-transform-filter";
import autoMergeLevel2 from "redux-persist/es/stateReconciler/autoMergeLevel2";
import storage from "redux-persist/es/storage";
import { IdeMessenger, IIdeMessenger } from "../context/IdeMessenger";
import { chatDebugMiddleware } from "./chatDebugMiddleware";
import { keptOpenStateMiddleware } from "./keptOpenStateMiddleware";
import { sessionOpenMiddleware } from "./sessionOpenMiddleware";
import blockedCallsReducer from "./slices/blockedCallsSlice";
import configReducer from "./slices/configSlice";
import editModeStateReducer from "./slices/editState";
import indexingReducer from "./slices/indexingSlice";
import { profilesReducer } from "./slices/profilesSlice";
import sessionReducer from "./slices/sessionSlice";
import tabsReducer from "./slices/tabsSlice";
import { withRuntimes } from "./sessions/middleware";
import { slotsMiddleware } from "./sessions/slots";
import runtimesReducer from "./sessions/runtimesSlice";
import uiReducer from "./slices/uiSlice";

const rootReducer = combineReducers({
  session: sessionReducer,
  ui: uiReducer,
  editModeState: editModeStateReducer,
  config: configReducer,
  indexing: indexingReducer,
  tabs: tabsReducer,
  profiles: profilesReducer,
  blockedCalls: blockedCallsReducer,
  runtimes: runtimesReducer,
});

const saveSubsetFilters = [
  createFilter("session", [
    "id",
    "lastSessionId",
    "lastSessionIdByWorkspace",
    "title",
    // Lets start-up tell whether the stored session is this workspace's
    "sessionWorkspaceDirectory",

    // Persist edit mode in case closes in middle
    "mode",

    // higher risk to persist
    // codeBlockApplyStates
    // symbols
  ]),
  createFilter("editModeState", [
    "returnToMode",
    "lastNonEditSessionWasEmpty",
    "codeToEdit",
  ]),
  createFilter("config", []),
  createFilter("ui", [
    "policyLevels",
    "toolSettings",
    "toolGroupSettings",
    "ruleSettings",
    "reasoningSettings",
    "promptCacheSettings",
    "dismissedCacheTips",
    "applyToolChangesAtOnce",
    "archivedAgents",
    "archivedSessions",
  ]),
  createFilter("indexing", []),
  createFilter("tabs", ["tabs"]),
  createFilter("profiles", ["preferencesByProfileId", "selectedProfileId"]),
];

/** Exported so a test can feed it the state an older build saved. */
export const migrations: MigrationManifest = {
  "0": (state) => {
    const oldState = state as any;

    return {
      config: {
        defaultModelTitle: oldState?.state?.defaultModelTitle ?? undefined,
      },
      session: {
        id: oldState?.state?.sessionId ?? "",
      },
      tabs: {
        tabs: [
          {
            id:
              Date.now().toString(36) + Math.random().toString(36).substring(2),
            title: "Chat 1",
            isActive: true,
          },
        ],
      },
      _persist: oldState?._persist,
    };
  },
  // One approval mode and its switches became a level per policy area. The
  // old saved settings carry over as equal or stricter, never looser.
  "2": (state) => {
    const ui = (state as any)?.ui;
    if (!ui || ui.policyLevels) return state as any;
    const { approvalMode, approvalCategories, ...rest } = ui;
    delete rest.approvalMcpServers;
    return {
      ...(state as any),
      ui: {
        ...rest,
        policyLevels: migrateApproval({
          mode: approvalMode,
          categories: approvalCategories,
        }),
      },
    };
  },
  // Saved levels are read the way a settings file reads them (old spellings,
  // IDGAF on Questions as Delegate), so no chip gets a value it has no entry for.
  "3": (state) => {
    const ui = (state as any)?.ui;
    if (!ui?.policyLevels) return state as any;
    return {
      ...(state as any),
      ui: { ...ui, policyLevels: normalizeLevels(ui.policyLevels).levels },
    };
  },
  // The `runtimes` key is new and is never stored, so saved state needs no
  // change: it carries over as it is.
  "4": (state) => state as any,
};

const persistConfig = {
  version: 4,
  key: "root",
  storage,
  // Sessions parked in this window hold aborters and whole histories, and
  // nothing restarts after a reload: they are never written
  blacklist: ["runtimes"],
  transforms: [...saveSubsetFilters],
  stateReconciler: autoMergeLevel2,
  migrate: createMigrate(migrations, { debug: false }),
};

const persistedReducer = persistReducer<ReturnType<typeof rootReducer>>(
  persistConfig,
  withRuntimes(rootReducer as never) as unknown as typeof rootReducer,
);

export function setupStore(options: { ideMessenger?: IIdeMessenger }) {
  const ideMessenger = options.ideMessenger ?? new IdeMessenger();

  const logger = createLogger({
    // Customize logger options if needed
    collapsed: true, // Collapse console groups by default
    timestamp: false, // Remove timestamps from log
    diff: true, // Show diff between states
  });

  const created = configureStore({
    // persistedReducer causes type errors with async thunks
    reducer: persistedReducer as unknown as typeof rootReducer,
    // reducer: rootReducer,
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({
        serializableCheck: false,
        thunk: {
          extraArgument: {
            ideMessenger,
          },
        },
      }).concat(
        chatDebugMiddleware,
        keptOpenStateMiddleware,
        sessionOpenMiddleware(ideMessenger),
        slotsMiddleware(ideMessenger),
      ),
    // This can be uncommented to get detailed Redux logs
    // .concat(logger),
  });
  // What the masker does is the person's `show-whole-command` switch
  setShowWholeCommandSource(() =>
    builtinIsOn(
      created.getState().ui.policyExtras?.builtin,
      "show-whole-command",
    ),
  );
  setMaskSecretsSource(() =>
    builtinIsOn(created.getState().ui.policyExtras?.builtin, "mask-secrets"),
  );
  return created;
}

export type ThunkExtrasType = {
  ideMessenger: IIdeMessenger;
  /** Set when the thunk runs under a session scope (redux/sessions/scope.ts) */
  sessionId?: string;
};

export type ThunkApiType = {
  state: RootState;
  extra: ThunkExtrasType;
};

export type AppThunkDispatch = ThunkDispatch<
  RootState,
  ThunkExtrasType,
  UnknownAction
>;

export const store = setupStore({});

export type RootState = ReturnType<typeof rootReducer>;

export type AppDispatch = typeof store.dispatch;

export const persistor = persistStore(store);
