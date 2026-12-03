// Проверяем права доступа

if (!isRegistrar()) {

    window.location.replace("index.html");

} else {

    document.body.hidden = false;

    const user = getAuthSession();

    document.querySelector("#current-user")
        .textContent = `${user.login} · Регистратор`;


    // Возвращение в земельный реестр

    document.querySelector("#back-to-registry")
        .addEventListener("click", function() {

            window.location.href = "index.html";

        });


    // Выход из аккаунта

    document.querySelector("#logout-button")
        .addEventListener("click", function() {

            sessionStorage.removeItem("auth-session");

            window.location.replace("index.html");

        });

// ======================================
// СОСТОЯНИЕ СЕТИ БЛОКЧЕЙНА
// ======================================

const nodeSelect = document.querySelector("#node-select");
const networkTable = document.querySelector("#network-nodes");

nodeSelect.value = CURRENT_PORT;


// Переход к разделу сети

document.querySelector("#open-network")
    .addEventListener("click", function() {

        document.querySelector("#network-section")
            .scrollIntoView({
                behavior: "smooth"
            });
    });


// Переключение между нодами

nodeSelect.addEventListener("change", function() {

    const url = new URL(window.location.href);

    url.searchParams.set("node", nodeSelect.value);
    url.hash = "network-section";

    window.location.href = url.toString();
});


// Получение данных от сервера

async function getNetworkData(url) {

    try {
        const response = await fetch(url, {
            signal: AbortSignal.timeout(3000),
            cache: "no-store"
        });

        if (!response.ok) {
            throw new Error("Ошибка ответа сервера");
        }

        return await response.json();

    } catch (error) {
        return null;
    }
}


// Перевод состояний ноды на русский язык

const nodeStates = {
    synced: "Синхронизирована",
    syncing: "Синхронизация",
    behind: "Отстаёт",
    corrupted: "Цепочка повреждена",
    fork_detected: "Обнаружено расхождение",
    consensus_pending: "Ожидает согласования"
};


// Получение состояния всех нод

let networkLoading = false;

async function loadNetworkStatus() {

    if (networkLoading) {
        return;
    }

    networkLoading = true;

    try {

        // Получаем список известных нод
        const knownNodes = await getNetworkData(
            `${API_URL}/nodes`
        );

        // Получаем состояние каждой ноды
        const nodes = await Promise.all(
            NODE_PORTS.map(async port => {

                const data = await getNetworkData(
                    `http://127.0.0.1:${port}/status`
                );

                return {
                    port: port,
                    data: data
                };
            })
        );

        // Подсчитываем доступные ноды
        const onlineCount = nodes.filter(
            node => node.data !== null
        ).length;

        // Находим текущую ноду
        const currentNode = nodes.find(
            node => node.port === CURRENT_PORT
        ).data;

        // Проверяем наличие доступного лидера
        const leader = nodes.find(
            node => node.data?.is_leader === true
        );

        // Обновляем основные показатели

        document.querySelector("#network-online").textContent =
            `${onlineCount} из ${NODE_PORTS.length}`;

        document.querySelector("#network-role").textContent =
            currentNode
                ? (currentNode.is_leader ? "Лидер" : "Участник")
                : "Недоступна";

        document.querySelector("#network-blocks").textContent =
            currentNode?.chain_length ?? "—";

        // Очищаем старую таблицу
        networkTable.innerHTML = "";

        // Заполняем таблицу

        nodes.forEach(node => {

            const row = document.createElement("tr");

            const data = node.data;
            const isCurrent = node.port === CURRENT_PORT;

            if (isCurrent) {
                row.className = "current-node";
            }

            const values = [
                (data?.node_id || `node_${node.port}`) +
                    (isCurrent ? " (текущая)" : ""),

                data
                    ? (data.is_leader ? "Лидер" : "Участник")
                    : "—",

                data ? "В сети" : "Нет ответа",

                data
                    ? (nodeStates[data.node_state] || data.node_state)
                    : "—",

                data?.chain_length ?? "—",

                data?.latest_block_hash
                    ? data.latest_block_hash.slice(0, 12) + "..."
                    : "—"
            ];

            values.forEach((value, index) => {

                const cell = document.createElement("td");
                cell.textContent = value;

                // Цвет статуса подключения
                if (index === 2) {
                    cell.className = data
                        ? "node-online"
                        : "node-offline";
                }

                // Полный хэш при наведении
                if (index === 5 && data?.latest_block_hash) {
                    cell.title = data.latest_block_hash;
                }

                row.appendChild(cell);
            });

            networkTable.appendChild(row);
        });

        // Отображаем доступность лидера

        const message = document.querySelector("#network-message");

        if (leader) {
            message.textContent =
                `Лидер доступен: ${leader.data.node_id}`;

            message.className = "node-online";

        } else {
            message.textContent =
                "Лидер недоступен. Создание новых блоков невозможно.";

            message.className = "node-offline";
        }

        // Отображаем информацию из реестра нод

        document.querySelector("#network-known").textContent =
            Array.isArray(knownNodes)
                ? "Известные ноды: " +
                    knownNodes.map(node => node.node_id).join(", ")
                : "Не удалось получить список известных нод.";

        // Обновляем статус подключения в шапке

        const connection = document.querySelector("#connection-status");

        connection.textContent = currentNode
            ? `Подключено к Node ${CURRENT_PORT}`
            : `Нет ответа от Node ${CURRENT_PORT}`;

        connection.className = currentNode
            ? "connection-status online"
            : "connection-status offline";

        // Время обновления интерфейса

        document.querySelector("#network-updated").textContent =
            "Последняя проверка: " +
            new Date().toLocaleTimeString("ru-RU");
        // Обновляем информацию о синхронизации
        updateSyncPanel(nodes, currentNode);
        // Обновляем доступность создания блока
        mineNodeStatus = currentNode;

        updateMineButton();

    } finally {
        networkLoading = false;
    }
}


// Ручное обновление

document.querySelector("#refresh-network")
    .addEventListener("click", loadNetworkStatus);


// Загрузка при открытии страницы

loadNetworkStatus();


// Автоматическое обновление каждые 5 секунд

setInterval(loadNetworkStatus, 5000);

// ======================================
// ПРОСМОТР БЛОКЧЕЙНА
// ======================================

const blockchainList = document.querySelector("#blockchain-list");
const blockchainMessage = document.querySelector("#blockchain-message");
const refreshBlockchain = document.querySelector("#refresh-blockchain");


// Переход к разделу блокчейна

document.querySelector("#open-blockchain")
    .addEventListener("click", function() {

        document.querySelector("#blockchain-section")
            .scrollIntoView({
                behavior: "smooth"
            });
    });


// Преобразование времени в читаемый формат

function formatBlockTime(timestamp) {

    if (timestamp === null || timestamp === undefined) {
        return "—";
    }

    return new Date(timestamp * 1000)
        .toLocaleString("ru-RU");
}


// Создание поля с названием и значением

function addBlockField(container, label, value) {

    const field = document.createElement("div");
    field.className = "block-field";

    const title = document.createElement("strong");
    title.textContent = label;

    const content = document.createElement("span");
    content.textContent = value ?? "—";

    field.appendChild(title);
    field.appendChild(content);

    container.appendChild(field);
}

// Отображение транзакции

function createTransactionCard(transaction) {

    const card = document.createElement("div");
    card.className = "transaction-card";

    const title = document.createElement("h4");

    const transactionTypes = {
        GENESIS: "Начальная системная транзакция",
        REGISTER_LAND: "Регистрация участка",
        SELL_LAND: "Передача права собственности"
    };

    title.textContent =
        transactionTypes[transaction.type] || transaction.type;

    card.appendChild(title);

    // Названия полей транзакции
    const fieldNames = {
        type: "Тип операции",
        tx_id: "ID транзакции",
        tx_hash: "Хэш транзакции",
        land_id: "Номер участка",
        owner: "Владелец",
        seller: "Продавец",
        buyer: "Покупатель",
        address: "Адрес",
        area_sqm: "Площадь (м²)",
        approved_by: "Кем одобрено",
        application_id: "ID заявки",
        timestamp: "Дата транзакции",
        created_at: "Дата создания",
        file_hash: "Хэш файла"
    };

    // Выводим все поля, которые вернул сервер
    Object.entries(transaction).forEach(([key, value]) => {

        if (value === null || value === undefined) {
            return;
        }

        if (key === "timestamp" || key === "created_at") {
            value = formatBlockTime(value);
        }

        if (typeof value === "object") {
            value = JSON.stringify(value);
        }

        addBlockField(
            card,
            fieldNames[key] || key,
            value
        );

    });

    return card;
}

// Создание карточки блока

function createBlockCard(block) {

    const details = document.createElement("details");
    details.className = "block-item";

    const summary = document.createElement("summary");

    summary.textContent =
        `Блок № ${block.index}` +
        (block.index === 0 ? " — Genesis" : "") +
        ` | Транзакций: ${block.transactions.length}` +
        " | Подтверждён";

    details.appendChild(summary);

    const content = document.createElement("div");
    content.className = "block-content";

    addBlockField(content, "Номер блока", block.index);

    addBlockField(
        content,
        "Дата создания",
        formatBlockTime(block.timestamp)
    );

    addBlockField(content, "Статус", "Подтверждён");

    addBlockField(content, "Хэш блока", block.hash);

    addBlockField(
        content,
        "Хэш предыдущего блока",
        block.previous_hash
    );

    addBlockField(content, "Nonce", block.nonce);

    const heading = document.createElement("h3");
    heading.textContent = "Транзакции";

    content.appendChild(heading);

    // Добавляем каждую транзакцию блока
    block.transactions.forEach(transaction => {

        content.appendChild(
            createTransactionCard(transaction)
        );

    });

    details.appendChild(content);

    return details;
}

// Загрузка подтверждённой цепочки

async function loadBlockchain() {

    refreshBlockchain.disabled = true;

    blockchainMessage.textContent = "Загрузка блокчейна...";

    document.querySelector("#blockchain-node").textContent =
        `Текущая нода: node_${CURRENT_PORT}`;

    try {

        const response = await fetch(`${API_URL}/blocks`, {
            signal: AbortSignal.timeout(3000),
            cache: "no-store"
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(
                data.message || "Не удалось загрузить блокчейн."
            );
        }

        // Оставляем только подтверждённые блоки
        const blocks = data.filter(
            block => block.status === "confirmed"
        );

        // Сортируем блоки от новых к старым
        blocks.sort((a, b) => b.index - a.index);

        blockchainList.innerHTML = "";

        document.querySelector("#blockchain-count")
            .textContent = blocks.length;

        document.querySelector("#blockchain-last")
            .textContent = blocks.length
                ? `№ ${blocks[0].index}`
                : "—";

        // Выводим все блоки
        blocks.forEach(block => {

            blockchainList.appendChild(
                createBlockCard(block)
            );

        });

        blockchainMessage.textContent =
            blocks.length === 0
                ? "Подтверждённых блоков нет."
                : "";

        blockchainMessage.className = "";

    } catch (error) {

        blockchainList.innerHTML = "";

        document.querySelector("#blockchain-count")
            .textContent = "—";

        document.querySelector("#blockchain-last")
            .textContent = "—";

        blockchainMessage.textContent =
            "Ошибка загрузки блокчейна: " + error.message;

        blockchainMessage.className = "node-offline";

    } finally {

        refreshBlockchain.disabled = false;

    }
}


// Обновление по кнопке

refreshBlockchain.addEventListener("click", loadBlockchain);


// Загрузка при открытии страницы

loadBlockchain();

// ======================================
// СИНХРОНИЗАЦИЯ БЛОКЧЕЙНА
// ======================================

const syncButton = document.querySelector("#sync-button");
const syncMessage = document.querySelector("#sync-message");

let syncRunning = false;
let syncNodeAvailable = false;
let syncNodeBusy = false;


// Обновление доступности кнопки

function updateSyncButton() {

    syncButton.disabled =
        syncRunning || !syncNodeAvailable || syncNodeBusy;
}


// Отображение состояния синхронизации

function updateSyncPanel(nodes, currentNode) {

    // Получаем длины цепочек доступных соседних нод
    const lengths = nodes
        .filter(node =>
            node.port !== CURRENT_PORT &&
            Number.isInteger(node.data?.chain_length)
        )
        .map(node => node.data.chain_length);

    // Длина самой длинной цепочки среди соседей
    const maxLength = lengths.length
        ? Math.max(...lengths)
        : null;

    // Длина локальной цепочки
    const localLength = currentNode?.chain_length ?? null;

    // Количество недостающих блоков
    const missing = localLength !== null && maxLength !== null
        ? Math.max(0, maxLength - localLength)
        : null;


    // Выводим показатели

    document.querySelector("#sync-local-length")
        .textContent = localLength ?? "—";

    document.querySelector("#sync-max-length")
        .textContent = maxLength ?? "—";

    document.querySelector("#sync-missing")
        .textContent = missing ?? "—";

    document.querySelector("#sync-state").textContent =
        currentNode
            ? (nodeStates[currentNode.node_state] ||
                currentNode.node_state)
            : "Недоступна";


    // Время последней синхронизации

    document.querySelector("#sync-last-time").textContent =
        currentNode?.last_sync_at
            ? "Последняя синхронизация: " +
                formatBlockTime(currentNode.last_sync_at)
            : "Время последней синхронизации неизвестно.";


    // Информация об отставании

    const info = document.querySelector("#sync-info");

    if (!currentNode) {

        info.textContent = "Текущая нода недоступна.";
        info.className = "node-offline";

    } else if (missing === null) {

        info.textContent =
            "Нет доступных соседних нод для сравнения цепочек.";

        info.className = "node-offline";

    } else if (missing > 0) {

        info.textContent =
            `Текущая нода отстаёт. Недостающих блоков: ${missing}.`;

        info.className = "node-offline";

    } else {

        info.textContent =
            "Отставания по длине цепочки не обнаружено.";

        info.className = "node-online";
    }


    // Проверяем доступность текущей ноды

    syncNodeAvailable = currentNode !== null;

    syncNodeBusy =
        currentNode?.node_state === "syncing" ||
        currentNode?.node_state === "consensus_pending";

    updateSyncButton();
}

// Ручной запуск синхронизации

syncButton.addEventListener("click", async function() {

    if (syncRunning) {
        return;
    }

    syncRunning = true;
    updateSyncButton();

    syncMessage.textContent = "Выполняется синхронизация...";
    syncMessage.className = "pending";

    try {

        // Отправляем запрос на синхронизацию
        const response = await fetch(`${API_URL}/sync`, {
            method: "POST",
            signal: AbortSignal.timeout(90000)
        });

        const result = await response.json();

        // Проверяем результат операции
        if (!response.ok || result.status !== "success") {

            throw new Error(
                result.message || "Ошибка синхронизации."
            );
        }

        // Обрабатываем результат

        if (result.result === "already_synced") {

            syncMessage.textContent =
                "Сервер не обнаружил более длинной цепочки.";

        } else {

            syncMessage.textContent =
                "Запрос синхронизации завершён. Добавлено блоков: " +
                result.blocks_added;
        }

        syncMessage.className = "success";

        // Обновляем информацию о блокчейне
        await loadBlockchain();



    } catch (error) {

        syncMessage.textContent =
            error.name === "TimeoutError"
                ? "Истекло время ожидания. Проверьте состояние ноды."
                : "Ошибка синхронизации: " + error.message;

        syncMessage.className = "error";

        console.error("Ошибка синхронизации:", error);

    } finally {

        syncRunning = false;

        updateSyncButton();

        // Обновляем состояние сети
        await loadNetworkStatus();
    }
});

// ======================================
// СОГЛАСОВАНИЕ БЛОКОВ
// ======================================

const mineButton = document.querySelector("#mine-block");
const blockMessage = document.querySelector("#block-message");
const consensusMessage = document.querySelector("#consensus-message");

let mining = false;
let consensusLoading = false;
let mineNodeStatus = null;
// Ожидающие заявки пользователей

let pendingApplications = null;

let applicationsLoading = false;

// Восстанавливаем последнее известное предложение
let lastProposal = JSON.parse(
    sessionStorage.getItem("lastProposal") || "null"
);


// Сохранение информации о предложении

function saveProposal() {

    sessionStorage.setItem(
        "lastProposal",
        JSON.stringify(lastProposal)
    );
}


// Проверка наличия незавершённого предложения

function hasUnfinishedProposal() {

    return lastProposal !== null &&
        lastProposal.status !== "confirmed" &&
        lastProposal.status !== "rejected";
}


// Управление доступностью кнопки создания блока

function updateMineButton() {

    const hint = document.querySelector("#mine-hint");

    mineButton.disabled = true;

    if (!isRegistrar()) {

        hint.textContent = "Требуются права регистратора.";

    } else if (!mineNodeStatus || !mineNodeStatus.is_leader) {

        hint.textContent =
            "Создавать блоки может только нода-лидер.";

    } else if (mining || hasUnfinishedProposal()) {

        hint.textContent =
            "Необходимо дождаться завершения согласования.";

    } else if (mineNodeStatus.node_state !== "synced") {

        hint.textContent =
            "Нода не готова к созданию нового блока.";

    } else if (pendingApplications === null) {

    hint.textContent =
        "Не удалось проверить наличие заявок.";

} else if (pendingApplications.length === 0) {

    hint.textContent =
        "Нет заявок для создания нового блока.";

} else {

    mineButton.disabled = false;

    hint.textContent =
        `Ожидают подтверждения: ${pendingApplications.length}`;
}
}

// Отображение результатов согласования

function renderConsensus() {

    const table = document.querySelector("#consensus-votes");

    table.innerHTML = "";

    const votes = lastProposal?.votes || {};
    const reasons = lastProposal?.reasons || {};

    // Подсчитываем известные голоса уникальных нод
    const acceptCount = NODE_PORTS.filter(
        port => votes[port] === "accept"
    ).length;

    const states = {
        pending: "Ожидание",
        confirmed: "Подтверждён",
        rejected: "Отклонён",
        unknown: "Неизвестно"
    };

    // Основная информация

    document.querySelector("#consensus-block").textContent =
        lastProposal ? `№ ${lastProposal.block_index}` : "—";

    document.querySelector("#consensus-transactions").textContent =
        lastProposal?.tx_count ?? "—";

    document.querySelector("#consensus-votes-count").textContent =
        lastProposal ? `${acceptCount} из 3` : "—";

    document.querySelector("#consensus-state").textContent =
        lastProposal ? states[lastProposal.status] : "—";

    document.querySelector("#consensus-id").textContent =
        "ID предложения: " +
        (lastProposal?.proposal_id ?? "—");

    document.querySelector("#consensus-hash").textContent =
        "Хэш блока: " +
        (lastProposal?.block_hash ?? "—");


    // Полоса голосования

    document.querySelector("#quorum-fill").style.width =
        `${acceptCount / 3 * 100}%`;

    const quorumText = document.querySelector("#quorum-text");

    if (votes["8000"] === "accept" && acceptCount >= 2) {

        quorumText.textContent =
            "По известным голосам кворум достигнут.";

    } else if (lastProposal?.status === "confirmed") {

        quorumText.textContent =
            "Блок подтверждён сервером. Не все голоса доступны.";

    } else {

        quorumText.textContent =
            "Необходимо минимум 2 голоса из 3, включая лидера.";
    }


    // Таблица голосования

    NODE_PORTS.forEach(port => {

        const row = document.createElement("tr");

        const vote = votes[port];

        const voteText = vote === "accept"
            ? "Принят"
            : vote === "reject"
                ? "Отклонён"
                : "Нет сведений";

        const values = [
            `node_${port}`,
            port === "8000" ? "Лидер" : "Участник",
            voteText,
            reasons[port] || "—"
        ];

        values.forEach((value, index) => {

            const cell = document.createElement("td");
            cell.textContent = value;

            if (index === 2) {

                cell.className = vote === "accept"
                    ? "vote-accept"
                    : vote === "reject"
                        ? "vote-reject"
                        : "vote-pending";
            }

            row.appendChild(cell);
        });

        table.appendChild(row);
    });

    updateMineButton();
}

// Получение результатов согласования

async function loadConsensus() {

    if (consensusLoading || !lastProposal) {
        return;
    }

    consensusLoading = true;

    try {

        // Проверяем подтверждённую цепочку лидера
        const blocks = await getNetworkData(
            `${LEADER_URL}/blocks`
        );

        if (!Array.isArray(blocks)) {
            throw new Error("Не удалось получить цепочку лидера.");
        }

        const confirmedBlock = blocks.find(block =>
            block.hash === lastProposal.block_hash &&
            block.status === "confirmed"
        );

        if (confirmedBlock) {

            const wasConfirmed =
                lastProposal.status === "confirmed";

            lastProposal.status = "confirmed";

            consensusMessage.textContent =
                `Блок № ${confirmedBlock.index} подтверждён ` +
                "и добавлен в цепочку лидера.";

            consensusMessage.className = "node-online";

            blockMessage.textContent =
                `Блок № ${confirmedBlock.index} успешно подтверждён.`;

            blockMessage.className = "success";

            // Обновляем реестр после нового подтверждения
            if (!wasConfirmed) {
                await loadBlockchain();

            }

        } else {

            // Запрашиваем предложение и голоса
            const response = await fetch(
                `${LEADER_URL}/proposals/` +
                encodeURIComponent(lastProposal.proposal_id),
                {
                    signal: AbortSignal.timeout(3000),
                    cache: "no-store"
                }
            );

            if (response.status === 404) {

                lastProposal.status = "unknown";

                consensusMessage.textContent =
                    "Предложение не найдено, " +
                    "блок отсутствует в подтверждённой цепочке.";

                consensusMessage.className = "vote-pending";

            } else {

                if (!response.ok) {
                    throw new Error("Ошибка получения предложения.");
                }

                const proposal = await response.json();

                // Получаем голоса от сервера
                Object.entries(proposal.votes || {})
                    .forEach(([node, vote]) => {

                        const port = NODE_PORTS.find(
                            port => node === `node_${port}` ||
                                node.endsWith(`:${port}`)
                        );

                        if (port) {
                            lastProposal.votes[port] = vote;
                        }
                    });

                if (proposal.status === "rejected") {

                    lastProposal.status = "rejected";

                    consensusMessage.textContent =
                        "Предложение отклонено сервером.";

                    consensusMessage.className = "node-offline";

                } else {

                    lastProposal.status = "pending";

                    consensusMessage.textContent =
                        "Ожидание окончательного подтверждения блока.";

                    consensusMessage.className = "vote-pending";
                }
            }
        }

        saveProposal();

    } catch (error) {

        consensusMessage.textContent =
            "Ошибка проверки согласования: " + error.message;

        consensusMessage.className = "node-offline";

    } finally {

        consensusLoading = false;
        renderConsensus();
    }
}

// Создание и согласование нового блока

mineButton.addEventListener("click", async function() {

    if (mineButton.disabled || !isRegistrar()) {
        return;
    }

    mining = true;
    updateMineButton();

    blockMessage.textContent =
        "Создание и согласование блока...";

    blockMessage.className = "pending";

    try {

        // Проверяем роль текущей ноды
        const status = await getNetworkData(`${API_URL}/status`);

        if (!status || !status.is_leader) {
            throw new Error("Создавать блоки может только лидер.");
        }

        if (status.node_state !== "synced") {
            throw new Error("Нода не готова к созданию блока.");
        }

        // Создаём предложение блока
        const response = await fetch(`${API_URL}/blocks/mine`, {

        method: "POST",

        headers: {
            "X-Registrar-Token": getAuthToken()
        },

        signal: AbortSignal.timeout(90000)

    });

        const result = await response.json();

        if (!response.ok || result.status !== "success") {

            throw new Error(
                result.message || "Не удалось создать блок."
            );
        }

        // Сохраняем информацию о новом предложении
        lastProposal = {
            proposal_id: result.proposal_id,
            block_index: result.block_index,
            block_hash: result.block_hash,
            tx_count: result.tx_count,
            status: "pending",
            votes: {},
            reasons: {}
        };


        // По текущей реализации бэкенда лидер
        // автоматически голосует перед рассылкой

        if (Array.isArray(result.broadcast)) {

            lastProposal.votes["8000"] = "accept";

            lastProposal.reasons["8000"] =
                "Автоматический голос лидера";


            // Обрабатываем ответы участников

            result.broadcast.forEach(item => {

                const port = NODE_PORTS.find(
                    port => item.peer.endsWith(`:${port}`)
                );

                if (!port) {
                    return;
                }

                if (item.success && item.response?.vote) {

                    lastProposal.votes[port] = item.response.vote;

                    lastProposal.reasons[port] =
                        item.response.reason || "Ответ получен";

                } else {

                    lastProposal.reasons[port] =
                        "Не удалось получить голос.";
                }
            });
        }

        saveProposal();
        renderConsensus();

        blockMessage.textContent =
            "Предложение создано. Проверяется результат.";

        // Проверяем окончательное подтверждение
        await loadConsensus();

    } catch (error) {

        blockMessage.textContent =
            error.name === "TimeoutError"
                ? "Истекло время ожидания. Проверьте цепочку " +
                  "и состояние ноды перед повторной попыткой."
                : error.message;

        blockMessage.className = "error";

    } finally {

    mining = false;

    await loadNetworkStatus();

    await loadApplications();

    updateMineButton();
}
});

// Переход к разделу согласования

document.querySelector("#open-consensus")
    .addEventListener("click", function() {

        document.querySelector("#consensus-section")
            .scrollIntoView({
                behavior: "smooth"
            });
    });


// Ручное обновление

document.querySelector("#refresh-consensus")
    .addEventListener("click", loadConsensus);


// Первоначальное отображение

renderConsensus();

if (lastProposal) {
    loadConsensus();
}


// Проверка незавершённого предложения каждые 5 секунд

setInterval(function() {

    if (lastProposal?.status === "pending") {
        loadConsensus();
    }

}, 5000);

// ======================================
// ЖУРНАЛ СОБЫТИЙ И ОШИБОК
// ======================================

const eventsList = document.querySelector("#events-list");
const eventsMessage = document.querySelector("#events-message");
const eventsLevel = document.querySelector("#events-level");
const eventsCategory = document.querySelector("#events-category");
const refreshEvents = document.querySelector("#refresh-events");

let systemEvents = [];
let eventsLoading = false;
let eventsAvailable = false;


// Названия уровней событий

const eventLevels = {
    INFO: "Информация",
    WARNING: "Предупреждение",
    ERROR: "Ошибка"
};


// Названия категорий

const eventCategories = {
    NETWORK: "Сеть",
    SYNC: "Синхронизация",
    CONSENSUS: "Согласование",
    INTEGRITY: "Целостность",
    VALIDATION: "Валидация",
    API: "API",

};

// Создание карточки события

function createEventCard(event) {

    const card = document.createElement("div");

    card.className =
        "event-card level-" + event.level.toLowerCase();


    // Шапка карточки

    const header = document.createElement("div");
    header.className = "event-header";

    const level = document.createElement("span");
    level.className = "event-level";

    level.textContent =
        eventLevels[event.level] || event.level;


    const category = document.createElement("span");

    category.textContent =
        eventCategories[event.category] || event.category;


    const time = document.createElement("span");
    time.className = "event-time";

    time.textContent = formatBlockTime(event.timestamp);


    header.appendChild(level);
    header.appendChild(category);
    header.appendChild(time);

    card.appendChild(header);


    // Системный код события

    const code = document.createElement("strong");
    code.className = "event-code";
    code.textContent = event.code;

    card.appendChild(code);


    // Описание события

    const description = document.createElement("p");
    description.className = "event-description";
    description.textContent = event.message;

    card.appendChild(description);


    // Дополнительная информация

    const extra = document.createElement("p");
    extra.className = "event-extra";

    let extraInfo = [`ID события: ${event.id}`];

    if (event.source_node) {

        extraInfo.push(
            `Нода-источник: ${event.source_node}`
        );
    }

    if (event.block_index !== null &&
        event.block_index !== undefined) {

        extraInfo.push(
            `Блок № ${event.block_index}`
        );
    }

    extra.textContent = extraInfo.join(" | ");

    card.appendChild(extra);

    return card;
}

// Отображение журнала событий

function renderEvents() {

    eventsList.innerHTML = "";

    // Если журнал недоступен, сохраняем сообщение об ошибке
    if (!eventsAvailable) {
        return;
    }


    // Подсчитываем события каждого уровня

    document.querySelector("#events-info-count").textContent =
        systemEvents.filter(
            event => event.level === "INFO"
        ).length;

    document.querySelector("#events-warning-count").textContent =
        systemEvents.filter(
            event => event.level === "WARNING"
        ).length;

    document.querySelector("#events-error-count").textContent =
        systemEvents.filter(
            event => event.level === "ERROR"
        ).length;


    // Получаем выбранные фильтры

    const selectedLevel = eventsLevel.value;
    const selectedCategory = eventsCategory.value;


    // Фильтруем события

    const filteredEvents = systemEvents.filter(event => {

        const levelMatches =
            selectedLevel === "ALL" ||
            event.level === selectedLevel;

        const categoryMatches =
            selectedCategory === "ALL" ||
            event.category === selectedCategory;

        return levelMatches && categoryMatches;
    });


    // Сортируем от новых событий к старым

    filteredEvents.sort((a, b) => b.id - a.id);


    // Добавляем карточки событий

    filteredEvents.forEach(event => {

        eventsList.appendChild(
            createEventCard(event)
        );
    });


    // Информация о количестве событий

    eventsMessage.textContent = filteredEvents.length
        ? `Показано событий: ${filteredEvents.length} из ${systemEvents.length}`
        : "Событий по выбранным фильтрам нет.";

    eventsMessage.className = "muted";
}

// Загрузка журнала событий

async function loadEvents() {

    if (eventsLoading) {
        return;
    }

    eventsLoading = true;
    refreshEvents.disabled = true;

    document.querySelector("#events-node").textContent =
        `Текущая нода: node_${CURRENT_PORT}`;

    try {

        // Получаем последние 200 событий

        const response = await fetch(
            `${API_URL}/events?limit=200`,
            {
                signal: AbortSignal.timeout(3000),
                cache: "no-store"
            }
        );

        if (!response.ok) {

            throw new Error(
                `Ошибка сервера: HTTP ${response.status}`
            );
        }

        const data = await response.json();

        if (!Array.isArray(data)) {

            throw new Error(
                "Некорректный формат журнала событий."
            );
        }


        // Сохраняем реальные события

        systemEvents = data;
        eventsAvailable = true;

        renderEvents();


        // Время обновления

        document.querySelector("#events-updated").textContent =
            "Последнее успешное обновление: " +
            new Date().toLocaleTimeString("ru-RU");

    } catch (error) {

        // Журнал текущей ноды недоступен

        systemEvents = [];
        eventsAvailable = false;

        eventsList.innerHTML = "";

        document.querySelector("#events-info-count")
            .textContent = "—";

        document.querySelector("#events-warning-count")
            .textContent = "—";

        document.querySelector("#events-error-count")
            .textContent = "—";

        document.querySelector("#events-updated")
            .textContent = "";

        eventsMessage.textContent =
            "Не удалось получить журнал событий текущей ноды.";

        eventsMessage.className = "node-offline";

        console.error("Ошибка загрузки журнала:", error);

    } finally {

        eventsLoading = false;
        refreshEvents.disabled = false;
    }
}

// Переход к разделу журнала

document.querySelector("#open-events")
    .addEventListener("click", function() {

        document.querySelector("#events-section")
            .scrollIntoView({
                behavior: "smooth"
            });
    });


// Ручное обновление

refreshEvents.addEventListener("click", loadEvents);


// Фильтрация событий

eventsLevel.addEventListener("change", renderEvents);

eventsCategory.addEventListener("change", renderEvents);


// Загрузка при открытии страницы

loadEvents();


// Автоматическое обновление каждые 5 секунд

setInterval(loadEvents, 5000);
// ======================================
// ПОСТУПИВШИЕ ЗАЯВКИ
// ======================================

const applicationsList =
    document.querySelector("#applications-list");

const applicationsMessage =
    document.querySelector("#applications-message");

const refreshApplications =
    document.querySelector("#refresh-applications");


// Создание карточки заявки

function createApplicationCard(transaction) {

    const card = document.createElement("div");

    card.className = "application-card";

    const title = document.createElement("h3");

    if (transaction.document_name && transaction.document_url) {
    const link = document.createElement("a");
    link.href = transaction.document_url;
    link.target = "_blank";
    link.textContent = transaction.document_name;
    link.className = "document-link";

    const field = document.createElement("div");
    field.className = "block-field";
    field.innerHTML = "<strong>Прикреплённый документ: </strong>";
    field.appendChild(link);
    card.appendChild(field);
}


    // Определяем тип заявки

    if (transaction.type === "REGISTER_LAND") {

        title.textContent = "Регистрация участка";

    } else if (transaction.type === "SELL_LAND") {

        title.textContent = "Передача права собственности";

    } else {

        title.textContent = transaction.type;
    }

    card.appendChild(title);


    // Общая информация

    addBlockField(
        card,
        "Номер участка",
        transaction.land_id
    );


    // Данные регистрации нового участка

    if (transaction.type === "REGISTER_LAND") {

        addBlockField(
            card,
            "Владелец",
            transaction.owner
        );

        addBlockField(
            card,
            "Адрес",
            transaction.address
        );

        addBlockField(
            card,
            "Площадь (м²)",
            transaction.area_sqm
        );
    }


    // Данные передачи права собственности

    if (transaction.type === "SELL_LAND") {

        addBlockField(
            card,
            "Текущий владелец",
            transaction.seller
        );

        addBlockField(
            card,
            "Новый владелец",
            transaction.buyer
        );
    }


    // Дополнительная информация

    addBlockField(
        card,
        "ID транзакции",
        transaction.tx_id
    );

    addBlockField(
        card,
        "Дата подачи",
        formatBlockTime(transaction.timestamp)
    );


    // Статус заявки

    const status = document.createElement("p");

    status.className = "application-status";

    status.textContent = "Ожидает подтверждения";

    card.appendChild(status);

    return card;
}
// Отображение списка заявок

function renderApplications() {

    applicationsList.innerHTML = "";


    // Если данные недоступны

    if (pendingApplications === null) {

        document.querySelector("#applications-count")
            .textContent = "—";

        document.querySelector("#applications-register")
            .textContent = "—";

        document.querySelector("#applications-transfer")
            .textContent = "—";

        return;
    }


    // Подсчитываем заявки по типам

    const registerCount = pendingApplications.filter(
        tx => tx.type === "REGISTER_LAND"
    ).length;

    const transferCount = pendingApplications.filter(
        tx => tx.type === "SELL_LAND"
    ).length;


    // Обновляем счётчики

    document.querySelector("#applications-count")
        .textContent = pendingApplications.length;

    document.querySelector("#applications-register")
        .textContent = registerCount;

    document.querySelector("#applications-transfer")
        .textContent = transferCount;


    // Проверяем наличие заявок

    if (pendingApplications.length === 0) {

        applicationsMessage.textContent =
            "Новых заявок нет.";

        return;
    }


    // Создаём карточки заявок

    pendingApplications.forEach(transaction => {

        const card = createApplicationCard(transaction);

        applicationsList.appendChild(card);

    });


    applicationsMessage.textContent =
        `Ожидают подтверждения: ${pendingApplications.length}`;
}
// Загрузка заявок из мемпула лидера

async function loadApplications() {

    if (applicationsLoading || !isRegistrar()) {
        return;
    }

    applicationsLoading = true;

    refreshApplications.disabled = true;

    try {

        const response = await fetch(
            `${LEADER_URL}/mempool`, {

                cache: "no-store",

                signal: AbortSignal.timeout(5000)

            }
        );


        if (!response.ok) {

            throw new Error(
                "Не удалось получить список заявок."
            );
        }


        const transactions = await response.json();


        if (!Array.isArray(transactions)) {

            throw new Error(
                "Некорректный ответ сервера."
            );
        }


        // Проверяем, изменился ли список заявок

        const changed =
            JSON.stringify(transactions) !==
            JSON.stringify(pendingApplications);


        pendingApplications = transactions;


        // Обновляем карточки только при изменениях

        if (changed) {

            renderApplications();
        }


        applicationsMessage.className = "";


        // Время последнего успешного обновления

        document.querySelector("#applications-updated")
            .textContent =
                "Последнее обновление: " +
                new Date().toLocaleTimeString("ru-RU");


    } catch (error) {

        pendingApplications = null;

        renderApplications();

        applicationsMessage.textContent =
            "Не удалось загрузить заявки. " +
            "Проверьте доступность ноды-лидера.";

        applicationsMessage.className = "error";


    } finally {

        applicationsLoading = false;

        refreshApplications.disabled = false;

        updateMineButton();
    }
}
// Ручное обновление заявок

refreshApplications.addEventListener(
    "click",
    loadApplications
);


// Первоначальная загрузка

loadApplications();


// Автоматическое обновление

setInterval(loadApplications, 5000);
}