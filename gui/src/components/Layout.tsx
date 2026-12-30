import { OnboardingModes } from "core/protocol/core";
import { ChatAnnouncer } from "./a11y/ChatAnnouncer";
import { resolveSessionSwitch } from "core/util/sessionSwitch";
import { useContext, useEffect } from "react";
import { useStore } from "react-redux";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import styled from "styled-components";
import { CustomScrollbarDiv } from ".";
import { AuthProvider } from "../context/Auth";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { LocalStorageProvider } from "../context/LocalStorage";
import { useCopyKeyFallback } from "../hooks/useCopyKeyFallback";
import { PaletteCommandListeners } from "../hooks/usePaletteCommandListeners";
import { RuntimeDrivers } from "../hooks/useRuntimeDrivers";
import { useWebviewListener } from "../hooks/useWebviewListener";
import { useAppDispatch, useAppSelector } from "../redux/hooks";
import { setCodeToEdit } from "../redux/slices/editState";
import { setShowDialog } from "../redux/slices/uiSlice";
import { enterEdit, exitEdit } from "../redux/thunks/edit";
import { loadPolicySettings } from "../redux/thunks/policySettings";
import { confirmSessionSwitch } from "../redux/thunks/interruptConfirm";
import { endBackgroundChats } from "../redux/sessions/leaveForNewWindow";
import { switchTo, type Leave } from "../redux/sessions/switch";
import type { RootState } from "../redux/store";
import { fontSize } from "../util";
import { ROUTES } from "../util/navigation";
import { FatalErrorIndicator } from "./config/FatalErrorNotice";
import TextDialog from "./dialogs";
import { InterruptConfirm } from "./InterruptConfirm";
import { McpElicitationWaiting } from "./McpElicitation/McpElicitationWaiting";
import { useMainEditor } from "./mainInput/TipTapEditor";
import { HiddenSessionsNotice } from "./sessions/HiddenSessionsNotice";
import {
  isNewUserOnboarding,
  OnboardingCard,
  useOnboardingCard,
} from "./OnboardingCard";
import OSRContextMenu from "./OSRContextMenu";

const LayoutTopDiv = styled(CustomScrollbarDiv)`
  height: 100%;
  position: relative;
  overflow-x: hidden;
`;

const GridDiv = styled.div`
  display: grid;
  grid-template-rows: 1fr auto;
  height: 100vh;
  overflow-x: visible;
`;

const Layout = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  // The shared settings file replaces what the webview remembered (IDGAF is
  // saved there like any other level)
  useEffect(() => {
    void dispatch(loadPolicySettings());
  }, [dispatch]);

  const onboardingCard = useOnboardingCard();
  const ideMessenger = useContext(IdeMessengerContext);

  const { mainEditor } = useMainEditor();
  const dialogMessage = useAppSelector((state) => state.ui.dialogMessage);

  const showDialog = useAppSelector((state) => state.ui.showDialog);
  const isInEdit = useAppSelector((store) => store.session.isInEdit);
  const isHome =
    location.pathname === ROUTES.HOME ||
    location.pathname === ROUTES.HOME_INDEX;

  /** Leaves the chat on screen for a new one; false when the person stays */
  const startNewSession = async (leave?: Leave): Promise<boolean> => {
    if (!isInEdit) {
      const outcome = await dispatch(
        switchTo({
          action: "newSession",
          leave,
          beforeSwitch: () => void navigate(ROUTES.HOME),
        }),
      );
      return outcome === "switched";
    }
    // Leaving Edit mode replaces the conversation in place
    if (
      !leave &&
      !(await dispatch(confirmSessionSwitch("newSession")).unwrap())
    ) {
      return false;
    }
    void navigate(ROUTES.HOME);
    await dispatch(exitEdit({}));
    return true;
  };

  useWebviewListener(
    "newSession",
    async () => {
      await startNewSession();
    },
    [isInEdit],
  );

  // "Open in new window" loads this chat from disk in the other panel, so it
  // cannot stay alive here, whatever the setting for a switch says: its work is
  // stopped, or the person stays and nothing opens. So do the chats in the
  // background
  useWebviewListener(
    "leaveForNewWindow",
    async () => {
      if (Object.keys(store.getState().runtimes.parked).length > 0) {
        return (
          (await dispatch(endBackgroundChats())) && startNewSession("stop")
        );
      }
      const setting = resolveSessionSwitch(store.getState().config.config.ui);
      if (setting === "stop") {
        void startNewSession();
        return true;
      }
      if (!(await dispatch(confirmSessionSwitch("newSession")).unwrap())) {
        return false;
      }
      return startNewSession("stop");
    },
    [isInEdit],
  );

  useWebviewListener(
    "isContinueInputFocused",
    async () => {
      return false;
    },
    [isHome],
    isHome,
  );

  useWebviewListener(
    "focusContinueInputWithNewSession",
    async () => {
      if (!isInEdit) {
        await startNewSession();
        return;
      }
      if (!(await dispatch(confirmSessionSwitch("newSession")).unwrap())) {
        return;
      }
      navigate(ROUTES.HOME);
      await dispatch(exitEdit({ openNewSession: true }));
    },
    [isHome, isInEdit],
    isHome,
  );

  useWebviewListener(
    "addModel",
    async () => {
      navigate("/models");
    },
    [navigate],
  );

  useWebviewListener(
    "navigateTo",
    async (data) => {
      if (data.toggle && location.pathname === data.path) {
        navigate("/");
      } else {
        navigate(data.path);
      }
    },
    [location, navigate],
  );

  useWebviewListener(
    "setupLocalConfig",
    async () => {
      onboardingCard.open(OnboardingModes.LOCAL);
    },
    [],
  );

  useWebviewListener(
    "setupApiKey",
    async () => {
      onboardingCard.open(OnboardingModes.API_KEY);
    },
    [],
  );

  useWebviewListener(
    "focusEdit",
    async () => {
      await ideMessenger.request("edit/addCurrentSelection", undefined);
      await dispatch(enterEdit({ editorContent: mainEditor?.getJSON() }));
      mainEditor?.commands.focus();
    },
    [ideMessenger, mainEditor],
  );

  useWebviewListener(
    "setCodeToEdit",
    async (payload) => {
      dispatch(
        setCodeToEdit({
          codeToEdit: payload,
        }),
      );
    },
    [],
  );

  useWebviewListener(
    "exitEditMode",
    async () => {
      await dispatch(exitEdit({}));
    },
    [],
  );

  useCopyKeyFallback();

  useEffect(() => {
    if (isNewUserOnboarding() && isHome) {
      onboardingCard.open();
    }
  }, [isHome]);

  return (
    <LocalStorageProvider>
      <AuthProvider>
        <LayoutTopDiv>
          <OSRContextMenu />
          <ChatAnnouncer />
          <PaletteCommandListeners />
          <div
            style={{
              scrollbarGutter: "stable both-edges",
              minHeight: "100%",
              display: "grid",
              gridTemplateRows: "1fr auto",
            }}
          >
            <TextDialog
              showDialog={showDialog}
              onEnter={() => {
                dispatch(setShowDialog(false));
              }}
              onClose={() => {
                dispatch(setShowDialog(false));
              }}
              message={dialogMessage}
            />

            <GridDiv>
              <Outlet />
              {/* The fatal error for chat is shown below input */}
              {!isHome && <FatalErrorIndicator />}
            </GridDiv>
            {/* The chat shows the question above its input; other pages here */}
            {!isHome && <InterruptConfirm floating />}
            {/* A server's question waits in the chat: say so on every other page */}
            {!isHome && <McpElicitationWaiting />}
            {/* The chat page does both of these itself. Here: a chat that is not
                on screen waits for the person, and such chats go on */}
            {!isHome && <HiddenSessionsNotice />}
            {!isHome && <RuntimeDrivers parkedOnly />}
          </div>
          <div style={{ fontSize: fontSize(-4) }} id="tooltip-portal-div" />
        </LayoutTopDiv>
      </AuthProvider>
    </LocalStorageProvider>
  );
};

export default Layout;
