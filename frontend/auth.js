// Порты нод
const NODE_PORTS = ["8000", "8001", "8002"];

const selectedPort = new URLSearchParams(
    window.location.search
).get("node");

const CURRENT_PORT = NODE_PORTS.includes(selectedPort)
    ? selectedPort
    : "8000";

const API_URL = `http://127.0.0.1:${CURRENT_PORT}`;

const LEADER_URL = "http://127.0.0.1:8000";


// Получение текущего пользователя
function getAuthSession() {

    try {

        const user = JSON.parse(
            sessionStorage.getItem("auth-session")
        );

        if (
            user &&
            ["USER", "REGISTRAR"].includes(user.role) &&
            typeof user.token === "string" &&
            user.token
        ) {
            return user;
        }

        return null;

    } catch (error) {

        return null;
    }
}


// Проверка прав регистратора
function isRegistrar() {

    return getAuthSession()?.role === "REGISTRAR";
}


// Получение токена
function getAuthToken() {

    return getAuthSession()?.token || "";
}