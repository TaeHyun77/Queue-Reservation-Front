import Cookies from "js-cookie";
import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import api from "../api/api";
import * as auth from "../api/auth";

export const LoginContext = React.createContext();
LoginContext.displayName = "LoginContextName";

const LoginContextProvider = ({ children }) => {

  const navigate = useNavigate();
  const [isLogin, setIsLogin] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [userInfo, setUserInfo] = useState({});
  const [roles, setRoles] = useState({ isUser: false, isAdmin: false });

  // 로그인 요청
  const login = async (username, password) => {                                                                                                                                          
    try {                                                                                                                                                                              
      const response = await auth.login(username, password);

      const accessToken = response.headers['access'];
      Cookies.set("accessToken", accessToken, { secure: true, sameSite: 'Strict' });

      loginCheck();
      alert(`로그인 성공`);
      navigate("/");
    } catch (error) {
      const errorData = error.response?.data;

      if (errorData?.message) {
        alert(errorData.message);
      } else {
        alert(`로그인 실패`);
      }
    }
  };

  // 로그인 여부
  const loginCheck = async () => {
    const accessToken = Cookies.get("accessToken");

    if (!accessToken) {
      console.log(`쿠키에 accessToken 없음`);
      logoutSetting();
      setAuthReady(true);
      return;
    }

    // api를 통해 보내는 모든 요청에 Authorization: Bearer {토큰} 헤더가 자동으로 포함
    api.defaults.headers.common.Authorization = `Bearer ${accessToken}`;

    let response;
    let data;

    try {
      response = await auth.info();
      data = response.data;

      if (data === "UNAUTHORIZED" || response.status === 401) {
        console.error(`accessToken이 만료되거나 인증 실패되었습니다.`);
        setAuthReady(true);
        return;
      }

      loginSetting(data, accessToken);
    } catch (error) {
      console.log(`error : ${error}`);

      if (error.response && error.response.status) {
        console.log(`status : ${error.response.status}`);
      }
    } finally {
      setAuthReady(true);
    }
  };

  // 로그인 세팅
  const loginSetting = (userData, accessToken) => {
    const { username, role, name, email, lastRewardDate, reward, credit, reserveList, createdAt, seats, startTime, endTime } = userData;

    api.defaults.headers.common.Authorization = `Bearer ${accessToken}`;
    setIsLogin(true);

    const updatedUserInfo = { username, role, name, email, lastRewardDate, reward, credit, reserveList, createdAt, seats, startTime, endTime };
    setUserInfo(updatedUserInfo);

    const updatedRoles = { isUser: false, isAdmin: false };

    if (role === "USER") {
      updatedRoles.isUser = true;
    } else if (role === "ADMIN") {
      updatedRoles.isAdmin = true;
    }

    setRoles(updatedRoles);
  };

  // 로그아웃 요청
  const logout = async () => {
    const check = window.confirm("로그아웃 하시겠습니까 ?");

    if (!check) return;

    try {
      await auth.logout();
    } catch (error) {
      // 400은 쓸 수 있는 refresh 토큰이 이미 없다는 뜻이므로 화면만 정리하면 된다
      // 그 외에는 토큰이 살아 있을 수 있어, 로그아웃된 것처럼 보이지 않게 로그인 상태를 유지한다
      if (error.response?.status !== 400) {
        alert("로그아웃하지 못했습니다. 잠시 후 다시 시도해주세요.");
        return;
      }
    }

    // 로그인 토큰을 지운 뒤에는 대기열 서버가 취소를 받지 않으므로, 예매 중이었다면 자리를 먼저 반납한다
    if (localStorage.getItem('expireTime')) {
      const queueType = localStorage.getItem('reserve_queue_type')?.split(':')[0];
      await auth.cancelQueue({ queueType }).catch(() => {});
    }

    alert("로그아웃 되었습니다.");
    logoutSetting();
    navigate("/");
  };

  // 로그아웃 세팅
  const logoutSetting = () => {
    delete api.defaults.headers.common.Authorization;

    Cookies.remove("accessToken");
    setIsLogin(false);
    setUserInfo(null);
    setRoles({ isUser: false, isAdmin: false });
  };

  const DeleteLogout = () => {
    logoutSetting();
    navigate("/");
  };

  useEffect(() => {
    loginCheck();
  }, []);

  return (
    <LoginContext.Provider
      value={{ isLogin, authReady, userInfo, roles, login, logout, DeleteLogout }}
    >
      {children}
    </LoginContext.Provider>
  );
};

export default LoginContextProvider;
