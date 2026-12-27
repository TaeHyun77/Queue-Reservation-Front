import React, { useEffect, useState, useContext } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { LoginContext } from "../contexts/LoginContextProvider";
import { ReservationFlowContext } from "../contexts/ReservationFlowGuard";
import Header from "../page/header/Header";
import * as auth from "../api/auth";
import "./Seat.css";

const Seat = () => {
    const location = useLocation();
    const navigate = useNavigate();
    const { isLogin, authReady, userInfo } = useContext(LoginContext);
    const { secondsLeft } = useContext(ReservationFlowContext);
    const { queueType, performanceScheduleId } = useParams();
    // 좌석 목록 응답에는 가격이 없으므로 이전 화면이 넘겨준 값을 사용한다
    const seatAmount = location.state?.seatAmount;

    useEffect(() => {
        if (authReady && !isLogin) navigate("/");
    }, [authReady, isLogin, navigate]);

    // 주소나 새 탭으로 바로 들어오면 가격을 알 수 없으므로 첫 화면으로 보낸다.
    // navigate를 쓰면 예매 이탈로 처리되어 원래 탭의 입장까지 취소되므로 페이지를 새로 연다
    useEffect(() => {
        if (seatAmount === undefined) window.location.replace("/");
    }, [seatAmount]);

    const [seatMap, setSeatMap] = useState(new Map());
    const [selectedSeats, setSelectedSeats] = useState([]);
    const [personCount, setPersonCount] = useState(1);
    const [isHolding, setIsHolding] = useState(false);

    const totalRows = 5;
    const totalCols = 5;

    const toggleSeat = (seatId) => {
        if (!userInfo?.username) {
            alert("로그인 후 예매를 진행할 수 있습니다.");
            return;
        }

        const isSelected = selectedSeats.includes(seatId);

        if (isSelected) {
            setSelectedSeats(prev => prev.filter(s => s !== seatId));
        } else {
            if (selectedSeats.length < personCount) {
                setSelectedSeats(prev => [...prev, seatId]);
            } else {
                alert(`최대 ${personCount}명까지만 선택할 수 있습니다.`);
            }
        }
    };

    // 예약 서버가 입장 토큰을 거절하면(403) 대기열을 다시 거쳐야 하므로 첫 화면으로 보낸다
    const handleEntryRejected = () => {
        alert("입장 시간이 지났거나 입장 정보가 올바르지 않습니다. 다시 예매해주세요.");
        navigate("/");
    };

    const getSeatList = async () => {
        try {
            const response = await auth.seatList(performanceScheduleId);
            const data = response.data;

            const map = new Map();
            data.forEach(seat => {
                map.set(seat.seatNumber, seat);
            });
            setSeatMap(map);
        } catch (error) {
            console.error("좌석 리스트 조회 실패:", error);
            if (error.response?.status === 403) handleEntryRejected();
        }
    };

    const goToPayment = async () => {
        if (selectedSeats.length === 0) {
            alert("좌석을 선택해주세요!");
            return;
        }
        if (isHolding) return;
        setIsHolding(true);

        try {
            const response = await auth.holdSeats({
                seatNumbers: selectedSeats,
                performanceScheduleId,
            });
            const { heldUntil } = response.data;

            navigate("/payment", {
                state: {
                    queueType,
                    performanceScheduleId,
                    seats: selectedSeats,
                    personCount,
                    seatAmount,
                    heldUntil,
                }
            });
        } catch (e) {
            const status = e.response?.status;
            if (status === 403) {
                handleEntryRejected();
                return;
            }
            const code = e.response?.data?.code ?? e.response?.data?.message ?? e.response?.data;
            if (status === 409 || code === 'SEAT_ALREADY_HELD') {
                alert("이미 선택된 좌석입니다. 좌석을 다시 선택해주세요.");
            } else if (status === 400) {
                alert("잘못된 요청입니다. 다시 시도해주세요.");
            } else {
                alert("좌석 선점에 실패했습니다. 다시 시도해주세요.");
            }
            await getSeatList();
        } finally {
            setIsHolding(false);
        }
    };

    const increasePerson = () => {
        setPersonCount(prev => Math.min(prev + 1, 5));
    };

    const decreasePerson = () => {
        setPersonCount(prev => Math.max(prev - 1, 1));
        setSelectedSeats(prev => prev.slice(0, personCount - 1));
    };

    useEffect(() => {
        getSeatList();
    }, []);

    if (seatAmount === undefined) return null;

    const totalPrice = selectedSeats.length * seatAmount;

    return (
        <>
            <Header />
            <div className="seat-page">
                <div className="seat-card">
                    <div className="seat-card-header">
                        <div className="seat-header-top">
                            <div>
                                <h2 className="seat-title">좌석 선택</h2>
                                <p className="seat-subtitle">원하는 좌석을 선택해주세요</p>
                            </div>
                            {secondsLeft > 0 && (
                                <div className="seat-timer">
                                    <span className="timer-label">남은 시간</span>
                                    <span className="timer-value">
                                        {Math.floor(secondsLeft / 60)}분 {(secondsLeft % 60) < 10 ? `0${secondsLeft % 60}` : secondsLeft % 60}초
                                    </span>
                                </div>
                            )}
                        </div>
                    </div>

                    <div className="stage-bar">STAGE</div>

                    <div className="seat-grid">
                        {[...Array(totalRows)].map((_, row) =>
                            [...Array(totalCols)].map((_, col) => {
                                const seatId = `${String.fromCharCode(65 + row)}${col + 1}`;
                                const seat = seatMap.get(seatId);
                                const isExist = !!seat;
                                const isReserved = seat?.isReserved;
                                const isSelected = selectedSeats.includes(seatId);

                                return (
                                    <div
                                        key={seatId}
                                        className={`seat
                                            ${!isExist ? "seat--disabled" : ""}
                                            ${isExist && isReserved ? "seat--reserved" : ""}
                                            ${isExist && !isReserved && isSelected ? "seat--selected" : ""}
                                            ${isExist && !isReserved && !isSelected ? "seat--available" : ""}
                                        `}
                                        onClick={() => isExist && !isReserved && toggleSeat(seatId)}
                                    >
                                        {!isExist ? "✕" : seatId}
                                    </div>
                                );
                            })
                        )}
                    </div>

                    <div className="seat-legend">
                        <div className="legend-item">
                            <span className="legend-box legend-available" />
                            <span>선택 가능</span>
                        </div>
                        <div className="legend-item">
                            <span className="legend-box legend-selected" />
                            <span>선택됨</span>
                        </div>
                        <div className="legend-item">
                            <span className="legend-box legend-reserved" />
                            <span>예약됨</span>
                        </div>
                    </div>

                    <div className="seat-divider" />

                    {userInfo?.username ? (
                        <div className="seat-bottom">
                            <div className="person-section">
                                <span className="section-label">인원 선택</span>
                                <div className="person-counter">
                                    <button className="counter-btn" onClick={decreasePerson}>−</button>
                                    <span className="counter-value">{personCount}명</span>
                                    <button className="counter-btn" onClick={increasePerson}>+</button>
                                </div>
                            </div>

                            <div className="seat-summary">
                                <div className="summary-row">
                                    <span className="summary-label">선택한 좌석</span>
                                    <span className="summary-value">
                                        {selectedSeats.length > 0 ? selectedSeats.join(", ") : "—"}
                                    </span>
                                </div>
                                <div className="summary-row">
                                    <span className="summary-label">좌석당 금액</span>
                                    <span className="summary-value">{seatAmount.toLocaleString()}원</span>
                                </div>
                                <div className="summary-row summary-total">
                                    <span className="summary-label">총 금액</span>
                                    <span className="summary-value summary-price">{totalPrice.toLocaleString()}원</span>
                                </div>
                            </div>

                            <button className="reserve-button" onClick={goToPayment} disabled={isHolding}>
                                {isHolding ? "처리 중..." : "예매하기"}
                            </button>
                        </div>
                    ) : (
                        <p className="login-warning">로그인 후 예매를 진행할 수 있습니다.</p>
                    )}
                </div>
            </div>
        </>
    );
};

export default Seat;
