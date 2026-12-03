function formatBlockTime(timestamp) {

    if (timestamp === null || timestamp === undefined) {
        return "—";
    }

    return new Date(timestamp * 1000)
        .toLocaleString("ru-RU");
}

async function checkConnection() {
    const statusElement = document.querySelector("#connection-status");

    try {
        const response = await fetch(`${API_URL}/status`);

        if (!response.ok) {
            throw new Error("Ошибка ответа сервера");
        }

        const data = await response.json();

        statusElement.textContent = "Сервер подключён";
        statusElement.className = "connection-status online";

        console.log("Информация о ноде:", data);

    } catch (error) {
        statusElement.textContent = "Нет подключения к серверу";
        statusElement.className = "connection-status offline";

        console.error("Ошибка подключения:", error);
    }
}

const registrationForm = document.querySelector("#registration-form");

registrationForm.addEventListener("submit", async function(event) {
    event.preventDefault();
    // Проверяем права пользователя

    const documentInput = document.querySelector("#document");
    const attachedFile = documentInput.files[0];

    console.log("=== ПРОВЕРКА ФАЙЛА ===");
    console.log("documentInput:", documentInput);
    console.log("attachedFile:", attachedFile);

    let documentUrl = null;
    let documentName = null;

    // Если файл выбран — сначала загружаем
    if (attachedFile) {
        console.log("✅ Файл выбран, начинаю загрузку:", attachedFile.name);
        const formData = new FormData();
        formData.append("file", attachedFile);

        try {
            const uploadResp = await fetch(`${API_URL}/upload`, {
                method: "POST",
                body: formData
            });
            const uploadResult = await uploadResp.json();
            if (uploadResp.ok && uploadResult.status === "success") {
                documentName = uploadResult.filename;
                documentUrl = `${API_URL}${uploadResult.url}`; // http://127.0.0.1:8000/files/...
            }
        } catch (e) {
            console.error("Ошибка загрузки файла:", e);
            // Не блокируем отправку заявки, просто без файла
        }
    } else {
        console.log("❌ Файл НЕ выбран, загрузка пропущена");
    }

    if (!getAuthSession()) {

    document.querySelector("#registration-message")
        .textContent = "Для подачи заявки необходимо войти в систему.";

    return;
    }
    // Получаем значения полей формы
    const landId = document.querySelector("#land-id").value.trim();
    const owner = document.querySelector("#owner").value.trim();
    const address = document.querySelector("#address").value.trim();
    const area = document.querySelector("#area").value.trim();

    const message = document.querySelector("#registration-message");

    // Очищаем предыдущее сообщение
    message.textContent = "";
    message.className = "";

    // Проверяем заполнение всех полей
    if (!landId || !owner || !address || !area) {
        message.textContent = "Заполните все обязательные поля.";
        message.className = "error";
        return;
    }

    // Проверяем корректность площади
    if (!Number.isFinite(Number(area)) || Number(area) <= 0) {
        message.textContent = "Укажите корректную площадь участка.";
        message.className = "error";
        return;
    }



    const landData = {
        land_id: landId,
        owner: owner,
        address: address,
        area_sqm: Number(area),
        document_name: documentName,
        document_url: documentUrl
    };

    try {
        const response = await fetch(`${API_URL}/transactions`, {

        method: "POST",

        headers: {
            "Content-Type": "application/json",
            "X-Registrar-Token": getAuthToken()
        },

        body: JSON.stringify({
            ...landData,
            type: "REGISTER_LAND"
        })

        });

        const result = await response.json();

        if (!response.ok || result.status !== "success") {
            throw new Error(result.message || result.error || "Не удалось зарегистрировать участок.");
        }

        // Сообщаем о принятии транзакции
        message.textContent = "Запись принята. Ожидается подтверждение блока.";
        message.className = "success";

        // Очищаем форму
        registrationForm.reset();

        // Загружаем подтверждённые участки
        await loadLandsFromBlockchain();
        // Обновляем список подтверждённых блоков


        console.log("Результат регистрации:", result);

    } catch (error) {
        message.textContent = error.message || "Ошибка при отправке заявки.";
        message.className = "error";

        console.error("Ошибка регистрации:", error);
    }
});


const lands = [];
let landsLoading = false;
let lastLandSnapshot = null;
let activeSearchQuery = "";

async function loadLandsFromBlockchain() {

    if (landsLoading) {
        return;
    }

    landsLoading = true;

    try {
        const response = await fetch(`${API_URL}/blocks`, {
            cache: "no-store",
            signal: AbortSignal.timeout(5000)
        });

        if (!response.ok) {
            throw new Error("Не удалось загрузить участки.");
        }

        const blocks = await response.json();

        // Получаем подтверждённые блоки по порядку
        const confirmedBlocks = blocks
            .filter(block => block.status === "confirmed")
            .sort((a, b) => a.index - b.index);

        // Не перерисовываем реестр, если ничего не изменилось
        const snapshot = JSON.stringify(confirmedBlocks);

        if (snapshot === lastLandSnapshot) {
            return;
        }

        const landsMap = new Map();

        // Запоминаем обработанные транзакции
        const processedTransactions = new Set();

        for (const block of confirmedBlocks) {

            for (const transaction of block.transactions) {

                // Исключаем повторные транзакции
                const txId = transaction.tx_id;

                if (processedTransactions.has(txId)) {
                    continue;
                }

                processedTransactions.add(txId);

                const landId = String(transaction.land_id);
                // Не отображаем тестовые участки в реестре
                if (landId === "TEST-001" || landId === "TEST-002") {
                    continue;
                }

                // Используем время подтверждённого блока
                const date = formatBlockTime(block.timestamp);


                // ПЕРВИЧНАЯ РЕГИСТРАЦИЯ УЧАСТКА

                if (transaction.type === "REGISTER_LAND") {

                    // Не создаём повторно существующий участок
                    if (landsMap.has(landId)) {
                        continue;
                    }

                    const newLand = {
                        id: landId,
                        name: `Участок № ${landId}`,
                        address: transaction.address || "",
                        area: `${Number(transaction.area_sqm).toLocaleString("ru-RU")} м²`,
                        currentOwner: transaction.owner,
                        since: `Владелец с ${date}`,

                        history: [
                            {
                                owner: transaction.owner,
                                startDate: date,
                                period: `${date} — настоящее время`,
                                event: "Первичная регистрация · Текущий владелец",
                                blockIndex: block.index
                            }
                        ]
                    };

                    landsMap.set(landId, newLand);
                }


                // ПЕРЕДАЧА ПРАВА СОБСТВЕННОСТИ

                else if (transaction.type === "SELL_LAND") {

                    const land = landsMap.get(landId);

                    if (!land || !transaction.buyer) {
                        continue;
                    }

                    // Завершаем период предыдущего владельца
                    const previousOwner =
                        land.history[land.history.length - 1];

                    previousOwner.period =
                        `${previousOwner.startDate} — ${date}`;

                    previousOwner.event = "Предыдущий владелец";


                    // Добавляем нового владельца в историю
                    land.history.push({
                        owner: transaction.buyer,
                        startDate: date,
                        period: `${date} — настоящее время`,
                        event: "Передача собственности · Текущий владелец",
                        blockIndex: block.index
                    });


                    // Обновляем текущего владельца участка
                    land.currentOwner = transaction.buyer;

                    land.since = `Владелец с ${date}`;
                }
            }
        }


        // Обновляем список земельных участков

        lands.length = 0;

        lands.push(...landsMap.values());


        // Сохраняем результаты текущего поиска

        renderResults(searchLands(activeSearchQuery));


        // Обновляем открытую карточку участка

        if (!detailsSection.hidden) {

            const openedLand = landsMap.get(
                detailsSection.dataset.landId
            );

            if (openedLand) {
                showDetails(openedLand, false);
            }
        }

        lastLandSnapshot = snapshot;

    } catch (error) {

        console.error("Ошибка загрузки участков:", error);

    } finally {

        landsLoading = false;
    }
}

const searchForm = document.querySelector("#search-form");
const searchInput = document.querySelector("#search-input");
const resultsSection = document.querySelector("#results-section");
const detailsSection = document.querySelector("#details-section");
const resultsContainer = document.querySelector("#results");
const emptyState = document.querySelector("#empty-state");

function renderResults(list) {
    resultsContainer.innerHTML = "";

    document.querySelector("#results-count").textContent =
        `Найдено: ${list.length}`;

    emptyState.hidden = list.length !== 0;

    list.forEach(land => {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "land-card";

        const number = document.createElement("span");
        number.className = "land-number";
        number.textContent = `Участок № ${land.id}`;

        const title = document.createElement("h3");
        title.textContent = land.name;

        const address = document.createElement("p");
        address.className = "land-address";
        address.textContent = land.address;

        const divider = document.createElement("div");
        divider.className = "card-divider";

        const ownerLabel = document.createElement("div");
        ownerLabel.className = "owner-label";
        ownerLabel.textContent = "Текущий владелец";

        const ownerName = document.createElement("div");
        ownerName.className = "owner-name";
        ownerName.textContent = land.currentOwner;

        card.append(number, title, address, divider, ownerLabel, ownerName);

        card.addEventListener("click", () => {
            showDetails(land);
        });

        resultsContainer.appendChild(card);
    });
}

function searchLands(query) {
    const value = query.trim().toLocaleLowerCase("ru");

    if (!value) {
        return lands;
    }

    return lands.filter(land => {
        return (
            land.id.toLocaleLowerCase("ru").includes(value) ||
            land.name.toLocaleLowerCase("ru").includes(value) ||
            land.address.toLocaleLowerCase("ru").includes(value) ||
            land.currentOwner.toLocaleLowerCase("ru").includes(value)
        );
    });
}

// ======================================
// ПЕРЕДАЧА ЗЕМЕЛЬНОГО УЧАСТКА
// ======================================

const transferPanel =
    document.querySelector("#transfer-panel");

const transferForm =
    document.querySelector("#transfer-form");

const transferMessage =
    document.querySelector("#transfer-message");

const openTransferButton =
    document.querySelector("#open-transfer");

const transferSubmit =
    document.querySelector("#transfer-submit");

const newOwnerInput =
    document.querySelector("#new-owner");


// Участок, открытый в данный момент
let selectedTransferLand = null;

let transferSending = false;
let transferVersion = 0;
const transferStatus =
    document.querySelector("#transfer-status");

// Номера участков с ожидающими заявками
let pendingTransferIds = null;

// Номер запроса для исключения устаревших ответов
let mempoolRequestVersion = 0;

// Проверяем возможность передачи участка

function canTransferSelectedLand() {

    return Boolean(
        getAuthSession() &&
        selectedTransferLand &&
        pendingTransferIds !== null &&
        !pendingTransferIds.has(
            String(selectedTransferLand.id)
        ) &&
        !transferSending
    );
}


// Обновляем кнопку и сообщение

function updateTransferAvailability() {

    openTransferButton.disabled =
        !canTransferSelectedLand();

    transferSubmit.disabled =
        !canTransferSelectedLand();

    transferStatus.hidden = true;

    if (!selectedTransferLand || !getAuthSession()) {
        return;
    }

    if (pendingTransferIds === null) {

        transferStatus.textContent =
            "Проверяем наличие ожидающих заявок...";

        transferStatus.hidden = false;

    } else if (
        pendingTransferIds.has(
            String(selectedTransferLand.id)
        )
    ) {

        transferForm.hidden = true;

        transferStatus.textContent =
            "На участок уже подана заявка. " +
            "Ожидается подтверждение регистратором.";

        transferStatus.hidden = false;
    }
}


// Получаем ожидающие заявки с лидера

async function loadTransferAvailability() {

    if (
        !getAuthSession() ||
        !selectedTransferLand ||
        transferSending
    ) {
        return;
    }

    const requestVersion = ++mempoolRequestVersion;

    try {

        const response = await fetch(
            `${LEADER_URL}/mempool`, {
                cache: "no-store",
                signal: AbortSignal.timeout(3000)
            }
        );

        if (!response.ok) {
            throw new Error("Мемпул недоступен");
        }

        const transactions = await response.json();

        if (!Array.isArray(transactions)) {
            throw new Error("Некорректный ответ сервера");
        }

        if (requestVersion !== mempoolRequestVersion) {
            return;
        }

        pendingTransferIds = new Set(
            transactions
                .filter(tx =>
                    tx.type === "SELL_LAND" ||
                    tx.type === "REGISTER_LAND"
                )
                .map(tx => String(tx.land_id))
        );

        updateTransferAvailability();

    } catch (error) {

        if (requestVersion !== mempoolRequestVersion) {
            return;
        }

        pendingTransferIds = null;

        updateTransferAvailability();

        transferStatus.textContent =
            "Не удалось проверить ожидающие заявки.";

        transferStatus.hidden = false;
    }
}


// Закрытие и очистка формы

function resetTransferForm() {

    transferVersion++;

    transferForm.hidden = true;
    transferForm.reset();

    transferMessage.textContent = "";
    transferMessage.className = "";
}


// Проверка авторизации

function updateTransferInterface() {

    const user = getAuthSession();

    transferPanel.hidden = !user;

    if (!user) {

        mempoolRequestVersion++;

        pendingTransferIds = null;

        resetTransferForm();

    }

    updateTransferAvailability();

    if (user && selectedTransferLand) {
        loadTransferAvailability();
    }
}


// Открытие формы передачи

openTransferButton.addEventListener("click", function() {

    if (!canTransferSelectedLand()) {
        return;
    }

    resetTransferForm();

    transferForm.hidden = false;

    newOwnerInput.focus();
});


// Отмена передачи

document.querySelector("#cancel-transfer")
    .addEventListener("click", function() {

        resetTransferForm();
    });


// Отправка заявки

transferForm.addEventListener("submit", async function(event) {

    event.preventDefault();

    if (!canTransferSelectedLand()) {
        return;
    }

    const newOwner = newOwnerInput.value.trim();

    // Получаем актуальные данные участка
    const land = lands.find(
        item => item.id === selectedTransferLand.id
    );

    transferMessage.textContent = "";
    transferMessage.className = "";


    // Проверяем существование участка

    if (!land) {

        transferMessage.textContent =
            "Участок не найден.";

        transferMessage.className = "error";

        return;
    }


    // Проверяем заполнение ФИО

    if (!newOwner) {

        transferMessage.textContent =
            "Введите ФИО нового владельца.";

        transferMessage.className = "error";

        return;
    }


    // Проверяем совпадение владельцев

    if (
        newOwner.toLowerCase() ===
        land.currentOwner.trim().toLowerCase()
    ) {

        transferMessage.textContent =
            "Новый владелец совпадает с текущим.";

        transferMessage.className = "error";

        return;
    }


    // Формируем транзакцию

    const transaction = {

        type: "SELL_LAND",

        land_id: land.id,

        seller: land.currentOwner,

        buyer: newOwner
    };


    const requestVersion = transferVersion;

    transferSending = true;
    mempoolRequestVersion++;

    transferSubmit.disabled = true;
    openTransferButton.disabled = true;

    transferMessage.textContent =
        "Отправляем заявку...";


    try {

        const response = await fetch(
            `${API_URL}/transactions`, {

                method: "POST",

                headers: {
                    "Content-Type": "application/json",
                    "X-Registrar-Token": getAuthToken()
                },

                body: JSON.stringify(transaction),

                signal: AbortSignal.timeout(10000)
            }
        );

        const result = await response.json();


        if (!response.ok || result.status !== "success") {

            throw new Error(
                result.message || "Не удалось отправить заявку."
            );
        }


        // Не обновляем сообщение другой карточки

        if (requestVersion === transferVersion) {

            transferForm.reset();

            transferForm.hidden = true;

            transferMessage.textContent =
                "Заявка отправлена. Ожидается подтверждение регистратором.";

            transferMessage.className = "success";
        }

        console.log("Заявка на передачу:", result);
        // Сразу блокируем повторную передачу

        if (pendingTransferIds === null) {
            pendingTransferIds = new Set();
        }

        pendingTransferIds.add(String(land.id));


    } catch (error) {

        if (requestVersion === transferVersion) {

            transferMessage.textContent =
                error.name === "TimeoutError"
                    ? "Сервер не ответил вовремя. Проверьте, поступила ли заявка."
                    : error.message;

            transferMessage.className = "error";
        }


    } finally {

    transferSending = false;

    updateTransferAvailability();

    loadTransferAvailability();
    }
});

function showDetails(land, scroll = true) {

    detailsSection.dataset.landId = String(land.id);
    // Очищаем форму при смене участка или владельца

    if (
        scroll ||
        selectedTransferLand?.id !== land.id ||
        selectedTransferLand?.currentOwner !== land.currentOwner
    ) {

        resetTransferForm();
    }


    // Запоминаем открытый участок

    selectedTransferLand = land;


    // Проверяем доступность передачи

updateTransferInterface();
    resultsSection.hidden = true;
    detailsSection.hidden = false;

    document.querySelector("#details-title").textContent = land.name;
    document.querySelector("#details-address").textContent =
        `Участок № ${land.id} · ${land.address}`;

    document.querySelector("#current-owner").textContent =
        land.currentOwner;

    document.querySelector("#owner-since").textContent = land.since;
    document.querySelector("#land-number").textContent = land.id;
    document.querySelector("#land-area").textContent = land.area;

    const historyContainer =
        document.querySelector("#ownership-history");

    historyContainer.innerHTML = "";

    land.history.forEach(item => {
        const entry = document.createElement("div");
        entry.className = "timeline-item";

        const date = document.createElement("p");
        date.className = "timeline-date";
        date.textContent = item.period;

        const owner = document.createElement("p");
        owner.className = "timeline-owner";
        owner.textContent = item.owner;

        const event = document.createElement("p");
        event.className = "timeline-event";
        event.textContent =`${item.event} · Блок № ${item.blockIndex}`;

        entry.append(date, owner, event);
        historyContainer.appendChild(entry);
    });

    if (scroll) {

        detailsSection.scrollIntoView({
            behavior: "smooth",
            block: "start"
        });

    }
}

searchForm.addEventListener("submit", event => {
    event.preventDefault();

    const query = searchInput.value;
    activeSearchQuery = query;
    const foundLands = searchLands(query);

    detailsSection.hidden = true;
    resultsSection.hidden = false;

    document.querySelector("#results-title").textContent =
        query.trim() ? "Результаты поиска" : "Земельные участки";

    renderResults(foundLands);
});

document.querySelector("#back-button").addEventListener("click", () => {
    detailsSection.hidden = true;
    resultsSection.hidden = false;

    resultsSection.scrollIntoView({
        behavior: "smooth",
        block: "start"
    });
});

renderResults(lands);
loadLandsFromBlockchain();
// Автоматическое обновление земельного реестра
setInterval(loadLandsFromBlockchain, 5000);

// ======================================
// СЕРВЕРНАЯ АВТОРИЗАЦИЯ
// ======================================

const authModal = document.querySelector("#auth-modal");

const loginForm = document.querySelector("#login-form");

const loginMessage = document.querySelector("#demo-auth-message");

const openLoginButton = document.querySelector("#open-login");

const logoutButton = document.querySelector("#logout-button");

const openRegistrationButton =
    document.querySelector("#open-registration");


// Удаляем данные старой демонстрационной авторизации

sessionStorage.removeItem("demo-users");
sessionStorage.removeItem("demo-user");


function updateAuthInterface() {

    const user = getAuthSession();

    const registrar = isRegistrar();

    const currentUser =
        document.querySelector("#current-user");


    // Кнопки входа и выхода

    openLoginButton.hidden = Boolean(user);

    logoutButton.hidden = !user;

    currentUser.hidden = !user;


    // Отображаем текущего пользователя

    if (user) {

        const roleName = registrar
            ? "Регистратор"
            : "Пользователь";

        currentUser.textContent =
            `${user.login} · ${roleName}`;

    } else {

        currentUser.textContent = "";
    }


    // Форма регистрации участка

    document.querySelector("#open-registration")
        .hidden = !user;

    document.querySelector("#registration-section")
        .hidden = !user;


    // Кнопка административной панели

    document.querySelector("#open-admin")
        .hidden = !registrar;


    // Кнопка передачи участка

    updateTransferInterface();
}

document.querySelector("#open-admin")
    .addEventListener("click", function() {

        if (!isRegistrar()) {
            return;
        }

        window.location.href = "admin.html";

    });

// Вход в систему

loginForm.addEventListener("submit", async function(event) {

    event.preventDefault();

    const login = document.querySelector("#login")
        .value.trim();

    const password = document.querySelector("#password")
        .value;

    const loginButton =
        document.querySelector("#login-submit");


    loginButton.disabled = true;

    loginMessage.textContent = "Выполняется вход...";
    loginMessage.className = "";


    try {

        const response = await fetch(`${API_URL}/login`, {

            method: "POST",

            headers: {
                "Content-Type": "application/json"
            },

            body: JSON.stringify({
                login: login,
                password: password
            }),

            signal: AbortSignal.timeout(5000)

        });


        const result = await response.json();


        // Проверяем ответ сервера

        if (!response.ok || result.status !== "success") {

            throw new Error(
                result.message || "Неверный логин или пароль."
            );
        }


        // Проверяем наличие роли и токена

        if (
            !["USER", "REGISTRAR"].includes(result.role) ||
            typeof result.token !== "string" ||
            !result.token
        ) {

            throw new Error(
                "Сервер вернул некорректные данные авторизации."
            );
        }


        // Сохраняем данные авторизации

        sessionStorage.setItem(

            "auth-session",

            JSON.stringify({

                login: result.login || login,

                role: result.role,

                token: result.token

            })

        );


        // Закрываем форму и обновляем интерфейс

        loginForm.reset();

        loginMessage.textContent = "";

        authModal.hidden = true;

        updateAuthInterface();


    } catch (error) {

        loginMessage.textContent = error.message;

        loginMessage.className = "error";


    } finally {

        loginButton.disabled = false;
    }
});

// Открытие окна авторизации

openLoginButton.addEventListener("click", function() {

    loginMessage.textContent = "";

    authModal.hidden = false;
});


// Закрытие окна авторизации

document.querySelector("#close-auth-modal")
    .addEventListener("click", function() {

        authModal.hidden = true;

        loginForm.reset();
    });


// Закрытие при нажатии на фон

authModal.addEventListener("click", function(event) {

    if (event.target === authModal) {

        authModal.hidden = true;

        loginForm.reset();
    }
});


// Выход из учётной записи

logoutButton.addEventListener("click", function() {

    sessionStorage.removeItem("auth-session");

    loginForm.reset();

    updateAuthInterface();

    window.scrollTo({
        top: 0,
        behavior: "smooth"
    });
});


// Переход к регистрации участка

openRegistrationButton.addEventListener("click", function() {

    if (!getAuthSession()) {
        return;
    }

    document.querySelector("#registration-section")
        .scrollIntoView({
            behavior: "smooth",
            block: "start"
        });
});



// Восстанавливаем авторизацию при открытии страницы
updateAuthInterface();

// Проверка ожидающих заявок каждые 5 секунд

setInterval(loadTransferAvailability, 5000);

checkConnection();

setInterval(checkConnection, 5000);