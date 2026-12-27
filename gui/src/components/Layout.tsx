// Modified in the "Continue非公式日本語版" fork (© Schwarzemona) - see FORK_CHANGES.md
import { OnboardingModes } from "core/protocol/core";
import { use, useEffect } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import styled from "styled-components";
import { CustomScrollbarDiv } from ".";
import { AuthProvider } from "../context/Auth";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { LocalStorageProvider } from "../context/LocalStorage";
import { useWebviewListener } from "../hooks/useWebviewListener";
import { useAppDispatch, useAppSelector } from "../redux/hooks";
import { setCodeToEdit } from "../redux/slices/editState";
import { setShowDialog } from "../redux/slices/uiSlice";
import { enterEdit, exitEdit } from "../redux/thunks/edit";
import { saveCurrentSession } from "../redux/thunks/session";
import { fontSize } from "../util";
import {
  buildConfigRoute,
  isChatVisiblePath,
  ROUTES,
} from "../util/navigation";
import { FatalErrorIndicator } from "./config/FatalErrorNotice";
import TextDialog from "./dialogs";
import { useMainEditor } from "./mainInput/TipTapEditor/MainEditorProvider";
import { useOnboardingCard } from "./OnboardingCard/hooks/useOnboardingCard";
import { isNewUserOnboarding } from "./OnboardingCard/utils";

const LayoutTopDiv = styled(CustomScrollbarDiv)`
  height: 100%;
  position: relative;
  overflow-x: hidden;
`;

const GridDiv = styled.div`
  display: grid;
  /* 暗黙カラムは max-content で広がり、右側のパネルがウィンドウ外へ
     押し出されるため minmax(0, 1fr) で幅をコンテナ内に固定する */
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: 1fr auto;
  height: 100vh;
  overflow-x: visible;
`;

const Layout = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const onboardingCard = useOnboardingCard();
  const ideMessenger = use(IdeMessengerContext);

  const { mainEditor } = useMainEditor();
  const dialogMessage = useAppSelector((state) => state.ui.dialogMessage);

  const showDialog = useAppSelector((state) => state.ui.showDialog);
  const isInEdit = useAppSelector((store) => store.session.isInEdit);
  const isHome =
    location.pathname === ROUTES.HOME ||
    location.pathname === ROUTES.HOME_INDEX;
  // 会話欄が描画されているか(設定パネルを開いていても true)。
  // 会話欄が生きているのに HOME へ遷移すると、設定パネルが閉じてしまう
  const isChatVisible = isChatVisiblePath(location.pathname);

  useWebviewListener(
    "newSession",
    async () => {
      if (!isChatVisible) {
        void navigate(ROUTES.HOME);
      }
      if (isInEdit) {
        await dispatch(exitEdit({}));
      } else {
        await dispatch(
          saveCurrentSession({
            openNewSession: true,
            generateTitle: true,
          }),
        );
      }
    },
    [isInEdit, isChatVisible],
  );

  useWebviewListener(
    "isContinueInputFocused",
    () => {
      return false;
    },
    [isChatVisible],
    // 会話欄が生きているなら、実際の入力欄の状態を返す側任せる
    isChatVisible,
  );

  useWebviewListener(
    "focusContinueInputWithNewSession",
    async () => {
      void navigate(ROUTES.HOME);
      if (isInEdit) {
        await dispatch(
          exitEdit({
            openNewSession: true,
          }),
        );
      } else {
        await dispatch(
          saveCurrentSession({
            openNewSession: true,
            generateTitle: true,
          }),
        );
      }
    },
    [isChatVisible, isInEdit],
    // 会話欄が生きているなら、新しいセッション開始とフォーカスは
    // 入力欄側のリスナーが処理するためここでは処理しない
    isChatVisible,
  );

  useWebviewListener(
    "addModel",
    () => {
      // /models はルートとして存在しないため、設定パネルのモデルタブへ遷移する
      void navigate(buildConfigRoute("models"));
    },
    [navigate],
  );

  useWebviewListener(
    "navigateTo",
    (data) => {
      if (data.toggle && location.pathname === data.path) {
        void navigate("/");
      } else {
        void navigate(data.path);
      }
    },
    [location, navigate],
  );

  useWebviewListener(
    "setupLocalConfig",
    () => {
      onboardingCard.open(OnboardingModes.LOCAL);
    },
    [],
  );

  useWebviewListener(
    "setupApiKey",
    () => {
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
    (payload) => {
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

  useEffect(() => {
    if (isNewUserOnboarding() && isHome) {
      onboardingCard.open();
    }
    // onboardingCard は useOnboardingCard が毎 render で再生成するオブジェクトで、
    // deps 追加は毎 render 再実行と activeTab リセットを招く。意図は isHome の変化のみに反応すること。
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [isHome]);

  return (
    <LocalStorageProvider>
      <AuthProvider>
        <LayoutTopDiv>
          <div
            style={{
              scrollbarGutter: "stable both-edges",
              minHeight: "100%",
              display: "grid",
              gridTemplateColumns: "minmax(0, 1fr)",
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
          </div>
          <div style={{ fontSize: fontSize(-2) }} id="tooltip-portal-div" />
        </LayoutTopDiv>
      </AuthProvider>
    </LocalStorageProvider>
  );
};

export default Layout;
