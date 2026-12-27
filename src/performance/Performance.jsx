import Cookies from 'js-cookie';
import React, { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { QUEUE_BASE_URL } from "../api/api";
import * as auth from "../api/auth";
import { LoginContext } from "../contexts/LoginContextProvider";
import Header from "../page/header/Header";
import "./Performance.css";

const formatDate = (date) =>
    `${date.getFullYear()}.${String(date.getMonth() + 1).padStart(2, '0')}.${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

const formatDuration = (minutes) => {
    if (!minutes) return '-';
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    if (h === 0) return `${m}분`;
    if (m === 0) return `${h}시간`;
    return `${h}시간 ${m}분`;
};

const CountdownButton = ({ openAt, onReserve }) => {
    // 오픈 시각이 없는 공연은 제한 없이 예매할 수 있다
    const openTime = openAt ? new Date(openAt).getTime() : null;

    const [canReserve, setCanReserve] = useState(!openTime || openTime <= Date.now());
    const [timeLeft, setTimeLeft] = useState('');

    useEffect(() => {
        if (!openTime || openTime <= Date.now()) {
            setCanReserve(true);
            return;
        }

        const update = () => {
            const diff = openTime - Date.now();
            if (diff <= 0) {
                setCanReserve(true);
                return;
            }
            const d = Math.floor(diff / 86400000);
            const h = Math.floor((diff % 86400000) / 3600000);
            const m = Math.floor((diff % 3600000) / 60000);
            const s = Math.floor((diff % 60000) / 1000);
            setTimeLeft(d > 0 ? `${d}일 ${h}시간 ${m}분 ${s}초` : h > 0 ? `${h}시간 ${m}분 ${s}초` : `${m}분 ${s}초`);
        };

        update();
        const interval = setInterval(update, 1000);
        return () => clearInterval(interval);
    }, [openTime]);

    if (canReserve) {
        return (
            <button className="performance-reserve-button" onClick={onReserve}>
                예매하기
            </button>
        );
    }

    return (
        <div className="performance-countdown">
            <p className="performance-countdown-date">🗓 {formatDate(new Date(openTime))} 오픈</p>
            <p className="performance-countdown-timer">⏱ {timeLeft}</p>
        </div>
    );
};

const MAX_COOKIE_RETRY = 3;
const COOKIE_RETRY_DELAY_MS = 1000;
const SSE_RECONNECT_DELAY_MS = 3000;

// 대기열 관련 로컬 상태(스토리지 + 접속 쿠키) 정리. 예매 취소와 서버측 만료·취소 처리에서 공통 사용
const clearQueueStorage = (userId) => {
    localStorage.removeItem('user_id');
    localStorage.removeItem('is_waiting');
    localStorage.removeItem('reserve_queue_type');
    localStorage.removeItem('performance_id');
    localStorage.removeItem('expireTime');

    if (userId) {
        Cookies.remove(`reserve-user-access-cookie-${userId}`);
    }
};

// 예약 서버는 입장 토큰(JWT)의 만료 시각으로 검사하므로, 화면의 남은 시간도 같은 값을 쓴다
const readTokenExpireAt = (userId) => {
    const payload = Cookies.get(`reserve-user-access-cookie-${userId}`).split('.')[1];
    return JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).exp * 1000;
};

const Performance = () => {
    const navigate = useNavigate();

    const { isLogin, userInfo } = useContext(LoginContext);
    const { venueId } = useParams();

    const [performanceId, setPerformanceId] = useState(null);
    const [performanceList, setPerformanceList] = useState([]);

    const [userId, setUserId] = useState('');
    const [reserveQueueType, setReserveQueueType] = useState(null);

    const [isWaiting, setIsWaiting] = useState(false);
    const [ranking, setRanking] = useState(null);
    const [confirmed, setConfirmed] = useState(false);
    const [sseRetryCount, setSseRetryCount] = useState(0); // 바뀌면 SSE를 새로 연결한다

    // 접속 시 받은 앵커. moved 이벤트의 절대 커서로 rank = R0 - (A - A0)를 계산한다.
    // 리스너 클로저가 최신 값을 참조해야 하므로 state가 아닌 ref로 관리
    const r0Ref = useRef(null); // init rank(R0)
    const a0Ref = useRef(0);    // init admittedThrough(A0)

    const getPerformanceList = useCallback(async () => {
        try {
            const response = await auth.performanceScheduleListByVenueId(venueId);
            console.log(response.data)

            const grouped = new Map();
            response.data.forEach(({ performance }) => grouped.set(performance.id, performance));

            setPerformanceList([...grouped.values()]);
        } catch (error) {
            console.error("공연 목록 조회 실패:", error);
        }
    }, [venueId]);

    const createQueueCookieWithRetry = async (queueType) => {
        for (let attempt = 1; attempt <= MAX_COOKIE_RETRY; attempt++) {
            try {
                await auth.createQueueCookie(queueType);
                return;
            } catch (err) {
                console.error(`쿠키 발급 시도 ${attempt}/${MAX_COOKIE_RETRY} 실패:`, err);
                if (attempt < MAX_COOKIE_RETRY) {
                    await new Promise((res) => setTimeout(res, COOKIE_RETRY_DELAY_MS));
                } else {
                    throw err;
                }
            }
        }
    };

    const registerUser = async (performance_id) => {
        if (!isLogin) {
            alert("예매 시 로그인이 필요합니다.");
            return;
        }
    
        const confirm = window.confirm("예매 하시겠습니까?");
        if (!confirm) return;
    
        // 회차로 나누면 같은 공연도 공연장마다 대기열이 달라지므로 공연마다 하나만 둔다
        const queueType = `performance_${performance_id}`;
    
        try {
            const response = await auth.register({ queueType });
            const data = response.data;
    
            switch (data) {
                // WAIT: 대기열 진입 후 SSE로 순번 갱신
                // ALLOW: 즉시 참가열 진입 → SSE init이 곧바로 confirmed를 보내 예매 페이지로 이동
                // 입장하면 30초 안에 토큰을 받아야 하므로, SSE 연결을 막는 alert을 띄우지 않고 바로 대기 화면으로 넘어간다
                case "REGISTERED_WAIT":
                case "REGISTERED_ALLOW":
                    const fullQueueType = queueType + ":user-queue:wait";
    
                    setPerformanceId(performance_id);
                    setReserveQueueType(fullQueueType);
                    setIsWaiting(true);
                    setUserId(userInfo?.username);
    
                    localStorage.setItem("user_id", userInfo?.username);
                    localStorage.setItem("is_waiting", "true");
                    localStorage.setItem("reserve_queue_type", fullQueueType);
                    localStorage.setItem("performance_id", performance_id);
                    break;
    
                case "ALREADY_EXISTS":
                    alert("이미 등록된 사용자입니다.");
                    break;
    
                default:
                    alert("알 수 없는 응답입니다. 다시 시도해주세요.");
                    break;
            }
        } catch (err) {
            const msg = err.response?.data?.message || "예약 중 에러 발생";
            alert(msg);
        }
    };

    // 서버측 취소·만료·유실(cancelled) 시 대기 상태를 정리하고 홈으로 이동한다.
    // 이미 서버에서 제거된 상태이므로 백엔드 취소 호출·확인창 없이 로컬 정리만 수행
    const handleExpired = useCallback(() => {
        const currentUserId = userId || localStorage.getItem('user_id');
        clearQueueStorage(currentUserId);
        alert('대기가 종료되었습니다. 다시 시도해주세요.');
        navigate('/');
    }, [userId, navigate]);

    useEffect(() => {
        if (!isWaiting || confirmed || !userId || !reserveQueueType) return;

        const queueType = reserveQueueType.split(":")[0];

        // EventSource는 헤더를 보낼 수 없어 로그인 토큰을 쿠키로 보낸다
        const params = new URLSearchParams({ queueType });
        const sse = new EventSource(`${QUEUE_BASE_URL}/queue/stream?${params}`, { withCredentials: true });
        let reconnectTimer;

        const reconnect = () => {
            // 다른 탭에서 로그아웃했으면 쿠키가 없어 계속 거절되므로 다시 로그인하게 한다.
            // 기다리는 동안 만료된 토큰은 서버가 받아 주므로, 예약 서버에 갱신을 요청하지 않는다
            if (!Cookies.get("accessToken")) {
                alert("로그인이 만료되었습니다. 다시 로그인해주세요.");
                navigate('/login');
                return;
            }
            setSseRetryCount((count) => count + 1);
        };

        sse.onopen = () => console.log("SSE 연결 성공!");

        // 접속 시 1회: 앵커(R0, A0) 저장. rank는 1부터, admittedThrough는 누적 승격 수
        sse.addEventListener("update", (event) => {
            const data = JSON.parse(event.data);
            r0Ref.current = data.rank;
            a0Ref.current = data.admittedThrough;
            setRanking(data.rank);
        });

        // 승격 팬아웃마다 절대 커서로 내 순번 재계산
        sse.addEventListener("moved", (event) => {
            // update(앵커)보다 먼저 도착하면 계산 불가 — 서버 merge 순서가 보장되지 않으므로 무시
            if (r0Ref.current === null) return;

            const data = JSON.parse(event.data);
            const rank = r0Ref.current - (data.admittedThrough - a0Ref.current);
            setRanking(Math.max(rank, 0)); // 표시용, 입장 확정은 confirmed로만 처리
        });

        sse.addEventListener("confirmed", async () => {
            try {
                localStorage.removeItem("is_waiting");
                await createQueueCookieWithRetry(queueType);
                localStorage.setItem('expireTime', readTokenExpireAt(userId));
                setConfirmed(true);

                const currentPerformanceId = performanceId || localStorage.getItem("performance_id");

                navigate(
                    `/performance_schedule/${venueId}/${currentPerformanceId}`,
                    { state: { reserveQueueType } }
                );
            } catch (err) {
                console.error("쿠키 발급 최종 실패:", err);
                alert("접속 토큰 발급에 실패했습니다. 다시 시도해주세요.");
            } finally {
                sse.close();
            }
        });

        // 본인 취소·만료·유실 → 대기 종료
        sse.addEventListener("cancelled", () => {
            sse.close();
            handleExpired();
        });

        // EventSource는 연결 레벨 오류도 error로 디스패치하지만 이때는 data가 없음.
        // 연결 오류는 다시 연결하고(백엔드 init이 앵커를 재전송), 서버가 보낸 error 이벤트만 종료 처리
        sse.addEventListener("error", (event) => {
            if (!event.data) {
                console.error("SSE 연결 오류, 다시 연결합니다");

                // 끊긴 연결은 브라우저가 다시 연결하지만, 502처럼 200이 아닌 응답을 받으면 포기하므로 직접 연결한다.
                // 서버가 복구되는 순간 요청이 몰리지 않도록 사람마다 다르게 기다린다
                if (sse.readyState === EventSource.CLOSED) {
                    reconnectTimer = setTimeout(reconnect, SSE_RECONNECT_DELAY_MS * (1 + Math.random()));
                }
                return;
            }

            try {
                const data = JSON.parse(event.data);
                alert(data.message || "대기열 정보가 없습니다.");
            } catch {
                alert("대기열 정보가 없습니다.");
            }
            sse.close();
        });

        return () => {
            clearTimeout(reconnectTimer);
            sse.close();
        };
    }, [isWaiting, confirmed, userId, reserveQueueType, performanceId, venueId, navigate, handleExpired, sseRetryCount]);

    const handleCancelQueue = async () => {
        const confirm = window.confirm("예매를 취소하시겠습니까?");
        if (!confirm) return;

        const currentUserId = userId || localStorage.getItem('user_id');
        const currentQueueType = reserveQueueType
            ? reserveQueueType.split(":")[0]
            : localStorage.getItem("reserve_queue_type")?.split(":")[0];

        if (!currentUserId || !currentQueueType) {
            alert("대기열 정보를 찾을 수 없습니다.");
            return;
        }

        try {
            const response = await auth.cancelQueue({ queueType: currentQueueType });

            if (!response.data) {
                alert("대기열 삭제 실패");
                return;
            }
        } catch (err) {
            alert(err.response?.data?.message || err.message);
            return;
        }

        clearQueueStorage(currentUserId);

        alert("예매 취소가 완료되었습니다.");
        navigate('/');
    };

    useEffect(() => {
        const savedUserId = localStorage.getItem("user_id");
        const waiting = localStorage.getItem("is_waiting") === "true";
        const savedQueueType = localStorage.getItem("reserve_queue_type");
        const savedPerformanceId = localStorage.getItem("performance_id");

        if (!savedUserId || !waiting || !savedQueueType) return;

        const restore = async () => {
            const queueType = savedQueueType.split(":")[0];

            try {
                // move-to-tail 완료를 기다린 뒤 SSE를 연결해야
                // init(update)이 밀린 뒤의 순번을 앵커로 전달함
                await auth.moveToTail(queueType);
            } catch (err) {
                // 실패 시 옛 순번 유지 (안전한 방향) — SSE init이 현재 상태를 재동기화
                console.error("move-to-tail 실패, 기존 순번 유지:", err);
            }

            setUserId(savedUserId);
            setReserveQueueType(savedQueueType);
            if (savedPerformanceId) setPerformanceId(savedPerformanceId);
            setIsWaiting(true); // SSE 연결은 이 시점 이후에 트리거됨
        };

        restore();
    }, []);

    useEffect(() => {
        getPerformanceList();
    }, [getPerformanceList]);

    if (isWaiting) {
        return (
            <>
                <Header />
                <div className="reservation-container">
                    <div className="reservation-icon">
                        {confirmed ? '🎉' : '🎟️'}
                    </div>
                    <h2>{confirmed ? '예약이 확정되었습니다!' : '대기 중입니다'}</h2>
                    <p className="reservation-username">
                        <strong>{userInfo?.username}</strong>님, 잠시만 기다려주세요.
                    </p>
                    <p className="reservation-desc">순서가 되면 자동으로 접속됩니다.</p>

                    {ranking !== null && !confirmed && (
                        <div className="reservation-rank">
                            <span className="reservation-rank-label">⏳ 현재 대기 순번</span>
                            <strong className="reservation-rank-number">{ranking}번</strong>
                        </div>
                    )}

                    {!confirmed && (
                        <p className="reservation-warning">
                            ⚠️ 새로고침 시 대기 순번이 가장 뒤로 이동합니다.
                        </p>
                    )}

                    {!confirmed && (
                        <button className="cancel-button" onClick={handleCancelQueue}>
                            예매 취소
                        </button>
                    )}
                </div>
            </>
        );
    }

    return (
        <>
            <Header />
            <div className="performance-page">
                <h2 className="performance-page-title">공연 목록</h2>

                {performanceList.length === 0 ? (
                    <div className="performance-empty">
                        <div className="performance-empty-icon">🎬</div>
                        <p className="performance-empty-text">등록된 공연이 없습니다</p>
                    </div>
                ) : (
                    <div className="performance-card-container">
                        {performanceList.map((performance) => (
                            <div key={performance.id} className="performance-card">
                                <span className="performance-type-badge">{performance.type}</span>

                                <div className="performance-title">
                                    {performance.title}
                                </div>

                                <div className="performance-duration">
                                    상영 시간 · {formatDuration(performance.duration)}
                                </div>

                                <CountdownButton
                                    openAt={performance.openAt}
                                    onReserve={() => registerUser(performance.id)}
                                />
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </>
    );
};

export default Performance;