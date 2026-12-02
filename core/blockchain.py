"""
core/blockchain.py

Класс Blockchain — цепочка связанных блоков.
Реализует:
- FR-01: создание genesis-блока при первом запуске
- FR-04: добавление блока в конец цепочки
- FR-07: хранение последовательности блоков
- FR-08: проверка целостности цепочки
- FR-12: работа с мемпулом (одобренные транзакции)
- FR-13: просмотр цепочки

Соответствует ТЗ второго спринта, п.6, п.7, п.9.
"""

import time
import threading
from typing import List, Dict, Any, Optional, Tuple

from core.block import Block
from core.transaction import Transaction
from storage.json_storage import BlockchainStorage
from core.validation import ValidationReport, ValidationError

from services.file_service import FileService

class Blockchain:
    """
    Цепочка блоков + мемпул + слой хранения.

    Мемпул — in-memory список (решение для 2 спринта).
    На 3 спринте будет заменён на SQLite-репозиторий.
    """

    # Служебная константа: 64 нуля — previous_hash для genesis-блока
    GENESIS_PREVIOUS_HASH = "0" * 64
    GENESIS_TIMESTAMP = 1792000000

    def __init__(self, storage_path: str = "blockchain.json", peers: list = None, node_id: str = "node"):
        self.storage = BlockchainStorage(storage_path)
        self.pending_transactions: List[Transaction] = []  # мемпул
        self.peers = peers or []
        self.lock = threading.RLock()
        self.node_id = node_id
        # UC-15 / FR-10: пробуем загрузить сохранённую цепочку
        if self.storage.exists():
            loaded = self.storage.load()
            if loaded:
                self.chain: List[Block] = loaded
                return

        # FR-01 / UC-10: если файла нет или он пуст/повреждён —
        # создаём genesis-блок
        self.chain = [self._create_genesis_block()]
        self.storage.save(self.chain)
        self.node_id = node_id

    # Genesis

    def _create_genesis_block(self) -> Block:
        """
        Создаёт первый блок цепочки (FR-01, ТЗ п.6).
        - index = 0
        - previous_hash = 64 нуля (не ссылается на другой блок)
        - содержит служебную транзакцию GENESIS
        - hash рассчитывается автоматически
        """
        now = self.GENESIS_TIMESTAMP

        genesis_tx = Transaction(
            tx_id="genesis-tx",
            type="GENESIS",
            land_id=None,
            timestamp=now,
            application_id=None,
            created_at=now,
            approved_by="SYSTEM",
        )

        return Block(
            index=0,
            timestamp=now,
            transactions=[genesis_tx.to_dict()],
            previous_hash=self.GENESIS_PREVIOUS_HASH,
            nonce=0,
            status="confirmed",
        )

    # Мемпул (FR-12)

    def add_transaction(self, tx: Transaction) -> Dict[str, Any]:
        """
        Кладёт одобренную транзакцию в мемпул.
        ТЗ п.11: заявки хранятся отдельно, после одобрения
        преобразуются в транзакцию и попадают в мемпул.
        """
        with self.lock:
            self.pending_transactions.append(tx)
        return {
            "status": "success",
            "message": "Transaction added to mempool",
            "mempool_size": len(self.pending_transactions),
        }

    def get_pending_transactions(self) -> List[Transaction]:
        """Возвращает копию мемпула (FR-12)."""
        return self.pending_transactions.copy()

    # Майнинг (UC-11, FR-04)

    def mine_block(self, miner_role: str = "REGISTRAR", is_leader: bool = False, consensus_manager=None) -> Dict[
        str, Any]:
        """
        Формирует ПРЕДЛОЖЕНИЕ нового блока (не добавляет в цепочку сразу).
        Добавление произойдет только после кворума (см. consensus.py).

        Только лидер может создавать предложения (Дополнение к Спринту 5).
        """
        # Шаг 1: проверка роли
        if miner_role != "REGISTRAR":
            return {
                "status": "error",
                "message": "Only REGISTRAR can mine blocks",
            }

        # Шаг 2: проверка лидера
        if not is_leader:
            return {
                "status": "error",
                "message": "Only the leader can propose new blocks",
                "error_code": "NOT_A_LEADER",
            }

        # Шаг 3: проверка мемпула
        if not self.pending_transactions:
            return {
                "status": "error",
                "message": "Mempool is empty, nothing to mine",
            }

        # Шаг 4: проверка перед майнингом (Раздел 5.7)
        if self.peers:
            from network.node_network import NodeNetwork
            network = NodeNetwork(self.peers)
            for peer_url in self.peers:
                status = network.get_peer_status(peer_url)
                if "error" not in status:
                    peer_length = status.get("chain_length", 0)
                    if peer_length > len(self.chain):
                        return {
                            "status": "error",
                            "message": "Нода отстает от сети. Сначала выполните синхронизацию (POST /sync).",
                            "error_code": "CHAIN_BEHIND",
                        }

        # Подготавливаем одобренные транзакции

        approved_transactions = []

        for tx in self.get_pending_transactions():
            tx_data = tx.to_dict()

            tx_data["approved_by"] = "REGISTRAR"

            # Пересчитываем хеш после изменения approved_by
            tx_data["tx_hash"] = None

            approved_tx = Transaction.from_dict(tx_data)

            approved_transactions.append(approved_tx.to_dict())
        # Шаг 5: создаем блок (пока не добавляем в цепочку!)
        previous_block = self.get_latest_block()
        new_block = Block(
            index=len(self.chain),
            timestamp=int(time.time()),
            transactions=approved_transactions,
            previous_hash=previous_block.hash,
            nonce=0,
        )

        # Шаг 6: создаем предложение (proposal) через ConsensusManager
        if consensus_manager:
            proposal = consensus_manager.create_proposal(
                block_data=new_block.to_dict(),
                leader_id=self.node_id
            )
            return {
                "status": "success",
                "message": "Proposal created. Waiting for quorum.",
                "proposal_id": proposal.proposal_id,
                "block_index": new_block.index,
                "block_hash": new_block.hash,
                "tx_count": len(new_block.transactions),
            }
        else:
            # Если consensus_manager не передан — возвращаем просто блок (fallback для тестов)
            return {
                "status": "success",
                "message": "Block mined (no consensus). Added to chain.",
                "block_data": new_block.to_dict(),
                "block_index": new_block.index,
                "block_hash": new_block.hash,
            }

    # Просмотр цепочки (FR-13, UC-12)

    def get_latest_block(self) -> Block:
        """Последний блок цепочки."""
        return self.chain[-1]

    def get_chain(self) -> List[Block]:
        """Возвращает всю цепочку (FR-13)."""
        return self.chain

    def get_chain_as_dicts(self) -> List[Dict[str, Any]]:
        """Цепочка в виде списка dict — для API/вывода (UC-12)."""
        return [block.to_dict() for block in self.chain]

    # Проверка целостности (FR-08, UC-13, NFR-01)

    def is_valid(self, check_files: bool = False) -> ValidationReport:
        """
        Проверяет целостность всей цепочки (ТЗ п.9, FR-08, FR-14, FR-16).

        Порядок проверки:
        1) Пересчет hash блока
        2) Сверка previous_hash с предыдущим блоком
        3) Пересчет tx_hash внутри блока
        4) (опционально) Проверка хеша внешнего файла (FR-16)

        НЕ падает на первой ошибке — собирает ВСЕ ошибки (FR-08).

        Args:
            check_files: если True — дополнительно проверяет file_hash
            для транзакций, у которых он задан.
        """
        report = ValidationReport()

        for i, block in enumerate(self.chain):
            # --- Шаг 1: Пересчёт хэша блока (4а) ---
            recalculated = block.calculate_hash()
            if recalculated != block.hash:
                report.add_error(ValidationError(
                    block_index=i,
                    error_type="BLOCK_HASH_MISMATCH",
                    expected=recalculated,
                    actual=block.hash,
                    description="Хэш блока не совпадает с пересчитанным",
                ))

            # --- Шаг 2: Проверка связи с предыдущим блоком (4б) ---
            if i > 0:
                previous_block = self.chain[i - 1]
                if block.previous_hash != previous_block.hash:
                    report.add_error(ValidationError(
                        block_index=i,
                        error_type="PREV_HASH_MISMATCH",
                        expected=previous_block.hash,
                        actual=block.previous_hash,
                        description="previous_hash не совпадает с хэшем предыдущего блока",
                    ))

            # --- Шаг 3: Проверка транзакций (FR-14) ---
            for j, tx in enumerate(block.transactions):
                # Получаем объект Transaction: если словарь — конвертируем, иначе работаем с ним.
                if isinstance(tx, dict):
                    tx_obj = Transaction.from_dict(tx)
                else:
                    tx_obj = tx

                # Пересчитываем хэш содержимого
                recalculated_tx_hash = tx_obj.calculate_hash()
                stored_tx_hash = getattr(tx_obj, "tx_hash", None)

                # Сравниваем
                if stored_tx_hash != recalculated_tx_hash:
                    report.add_error(ValidationError(
                        block_index=i,
                        tx_index=j,
                        error_type="TX_HASH_MISMATCH",
                        expected=recalculated_tx_hash,
                        actual=str(stored_tx_hash),
                        description="Хэш транзакции не совпадает с пересчитанным",
                    ))

                # --- Шаг 4: Проверка хеша внешнего файла (FR-16, опционально) ---
                if check_files and getattr(tx_obj, "file_hash", None):
                    file_path = tx_obj.extra.get("file_path")
                    if not file_path:
                        report.add_error(ValidationError(
                            block_index=i,
                            tx_index=j,
                            error_type="FILE_PATH_MISSING",
                            expected="file_path в extra",
                            actual="None",
                            description="Для проверки file_hash отсутствует путь к файлу",
                        ))
                    else:
                        ok, msg = FileService.verify_external_file(
                            file_path, tx_obj.file_hash
                        )
                        if not ok:
                            report.add_error(ValidationError(
                                block_index=i,
                                tx_index=j,
                                error_type="FILE_HASH_MISMATCH",
                                expected=tx_obj.file_hash,
                                actual=msg,
                                description="Хэш внешнего файла не совпадает",
                            ))

        return report

    # Вспомогательные методы (для 3 спринта — вычисление состояния)

    def get_land_history(self, land_id: str) -> List[Dict[str, Any]]:
        history = []
        for block in self.chain:
            for tx in block.transactions:
                if hasattr(tx, 'land_id'):
                    is_match = (tx.land_id == land_id)
                else:
                    is_match = (tx.get("land_id") == land_id)

                if is_match:
                    history.append({
                        "block_index": block.index,
                        "block_hash": block.hash,
                        "transaction": tx.to_dict() if hasattr(tx, 'to_dict') else tx,
                    })
        return history

    def get_land_owner(self, land_id: str) -> Optional[str]:
        owner = None
        for block in self.chain:
            for tx in block.transactions:
                if hasattr(tx, 'land_id'):
                    tx_land_id = tx.land_id
                    tx_type = tx.type
                    # Владелец лежит в extra (owner) или (buyer)
                    tx_owner = tx.extra.get("owner")
                    tx_buyer = tx.extra.get("buyer")
                else:
                    tx_land_id = tx.get("land_id")
                    tx_type = tx.get("type")
                    tx_owner = tx.get("owner")
                    tx_buyer = tx.get("buyer")

                if tx_land_id != land_id:
                    continue
                if tx_type == "REGISTER_LAND":
                    owner = tx_owner
                elif tx_type == "SELL_LAND":
                    owner = tx_buyer
        return owner

    # Сетевое взаимодействие (Спринт 4, Раздел 7)

    def validate_incoming_block(self, block_data: dict, require_confirmed: bool = True) -> Tuple[bool, str, str]:
        from core.block import Block

        # --- Шаг 1: Формат JSON ---
        try:
            new_block = Block.from_dict(block_data)
        except (KeyError, TypeError, ValueError):
            return False, "INVALID_JSON", "Неверный формат блока или отсутствуют поля"

        # --- Шаг 1.5: Блок должен быть подтверждён (для /receive_block и pull) ---
        if require_confirmed and new_block.status != "confirmed":
            return False, "BLOCK_NOT_CONFIRMED", "Блок ещё не подтверждён кворумом"

        # --- Шаг 2: Пересчет hash блока ---
        recalculated = new_block.calculate_hash()
        if recalculated != new_block.hash:
            return False, "BLOCK_HASH_MISMATCH", "Хэш блока не совпадает с пересчитанным"

        # --- Шаг 3: Проверка tx_hash каждой транзакции ---
        for tx in new_block.transactions:
            if not isinstance(tx, dict):
                return False, "INVALID_JSON", "Неверный формат транзакции"
            stored_tx_hash = tx.get("tx_hash")
            if not stored_tx_hash:
                return False, "TX_HASH_MISMATCH", "Отсутствует хэш транзакции"
            try:
                tx_obj = Transaction.from_dict(tx)
            except (KeyError, TypeError, ValueError):
                return False, "INVALID_JSON", "Неверная структура транзакции"
            if stored_tx_hash != tx_obj.calculate_hash():
                return False, "TX_HASH_MISMATCH", "Хэш транзакции не совпадает"

        # --- Шаг 4: Дубликат блока (только среди confirmed) ---
        for existing_block in self.chain:
            if existing_block.hash == new_block.hash and existing_block.status == "confirmed":
                return True, "BLOCK_ALREADY_EXISTS", "Блок уже подтвержден"

        # --- Шаг 5: Проверка previous_hash ---
        latest_block = self.get_latest_block()
        if new_block.previous_hash != latest_block.hash:
            # Здесь добавляем различие: если индекс блока больше, чем у нас — мы отстали
            if new_block.index > len(self.chain):
                return False, "CHAIN_BEHIND", "Нода отстала: пропущены блоки"
            elif new_block.index < len(self.chain):
                return False, "FORK_DETECTED", "Обнаружен форк: блок из другой ветки"
            else:
                return False, "PREV_HASH_MISMATCH", "Разрыв цепочки (previous_hash не совпадает)"

        # --- Шаг 6: Все проверки пройдены ---
        return True, "VALID", "Блок валиден"

    def receive_block(self, block_data: dict) -> Tuple[bool, str, str]:
        """
        Принимает блок от другой ноды, валидирует и добавляет в цепочку.
        Возвращает: (успех, код_ошибки_или_статуса, сообщение)
        """
        # Вызываем единый валидатор
        is_valid, code, message = self.validate_incoming_block(block_data)

        # Если валидация не пройдена — отклоняем
        if not is_valid:
            return False, code, message

        # Если блок уже есть — сообщаем об этом (идемпотентность)
        if code == "BLOCK_ALREADY_EXISTS":
            return True, code, message

        # Блок валиден — добавляем в цепочку под блокировкой
        from core.block import Block
        new_block = Block.from_dict(block_data)

        with self.lock:
            self.chain.append(new_block)
            self.storage.save(self.chain)

        return True, "ACCEPTED", "Блок принят и добавлен в цепочку"

