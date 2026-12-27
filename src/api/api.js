import axios from 'axios';
import Cookies from 'js-cookie';

// 빌드한 화면은 nginx가 두 서버와 같은 주소로 제공하므로 경로만 쓴다.
// npm start로 개발할 때는 화면의 주소가 달라 서버 주소를 직접 적는다.
const isDevelopment = process.env.NODE_ENV === 'development';
export const RESERVE_BASE_URL = isDevelopment ? 'http://localhost:8080' : '';
export const QUEUE_BASE_URL = isDevelopment ? 'http://localhost:8079' : '';

const PUBLIC_URLS = [
  '/reserve/login',
  '/reserve/member/create',
  '/reserve/member/check/validation',
  '/reserve/reToken'
];

const isPublicUrl = (url) => PUBLIC_URLS.some(u => url?.includes(u));

const api = axios.create({
  baseURL: RESERVE_BASE_URL,
  withCredentials: true,
});

const reTokenApi = axios.create({
  baseURL: RESERVE_BASE_URL,
  withCredentials: true,
});

// 요청 인터셉터 - 공개 API는 토큰 붙이지 않음
api.interceptors.request.use(
  (config) => {
    const accessToken = Cookies.get('accessToken');
    if (accessToken && !isPublicUrl(config.url)) {
      config.headers.Authorization = `Bearer ${accessToken}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// 응답 인터셉터 - 공개 API는 reToken 시도 안 함
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    if (
      error.response?.status === 401 &&
      !originalRequest._retry &&
      !isPublicUrl(originalRequest.url)
    ) {
      originalRequest._retry = true;

      try {
        const response = await reTokenApi.post('/reserve/reToken', {}, { withCredentials: true });
        const newAccessToken = response.headers['access'];  

        Cookies.set('accessToken', newAccessToken, { secure: true, sameSite: 'Strict' });
        api.defaults.headers.common.Authorization = `Bearer ${newAccessToken}`;
        originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;

        return api(originalRequest);
      } catch (err) {
        console.error('retoken 요청 실패');
        Cookies.remove('accessToken');
        return Promise.reject(err);
      }
    }

    return Promise.reject(error);
  }
);

export default api;