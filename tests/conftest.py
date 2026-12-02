import os
import sys


# чтобы pytest видел пакеты core/, storage/, services/
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))


import itertools
from types import SimpleNamespace

import pytest


from core.block import Block
from core.blockchain import Blockchain
from core.transaction import Transaction
from sync.consensus import ConsensusManager
from sync.event_log import EventLog
from sync.peer_registry import PeerRegistry, Peer
from sync.sync_manager import SyncManager

PEER_URL = "http://localhost:8001"


@pytest.fixture
def make_tx_obj():
    counter = itertools.count(1)

    def _make():
        n = next(counter)
        return Transaction(tx_id=f"tx-{n}", type="REGISTER_LAND", land_id=f"land-{n}",
                           timestamp=1700000000 + n, application_id=None,
                           created_at=1700000000 + n, approved_by="REGISTRAR")
    return _make


@pytest.fixture
def make_tx(make_tx_obj):
    def _make():
        tx = make_tx_obj()
        d = tx.to_dict()
        if not d.get("tx_hash"):
            d["tx_hash"] = tx.calculate_hash()
        return d
    return _make


@pytest.fixture
def next_block(make_tx):
    def _next(bc, status="confirmed"):
        idx = len(bc.chain)
        return Block(index=idx, timestamp=1792000000 + 60 * idx, transactions=[make_tx()],
                     previous_hash=bc.chain[-1].hash, status=status)
    return _next


@pytest.fixture
def add_block(next_block):
    def _add(bc):
        block = next_block(bc)
        bc.chain.append(block)
        return block
    return _add


@pytest.fixture
def build_chain(tmp_path, add_block):
    def _build(name, n=0, node_id=None):
        bc = Blockchain(
            storage_path=str(tmp_path / f"{name}.json"),
            node_id=node_id or name,      # ← добавить
        )
        for _ in range(n):
            add_block(bc)
        bc.storage.save(bc.chain)
        return bc
    return _build


class FakeNetwork:

    def __init__(self):
        self.chains = {}
        self.down = set()
        self.block_error = None

    def set_peer(self, url, blockchain):
        self.chains[url] = [b.to_dict() for b in blockchain.chain]

    def get_peer_status(self, url):
        if url in self.down or url not in self.chains:
            return {"error": "unreachable"}
        return {"chain_length": len(self.chains[url])}

    def get_peer_block(self, url, index):
        if self.block_error:
            raise self.block_error
        chain = self.chains.get(url)
        if url in self.down or chain is None or index >= len(chain):
            return {"error": "not found"}
        return chain[index]


@pytest.fixture
def network():
    return FakeNetwork()


@pytest.fixture
def make_manager(tmp_path, network, build_chain):
    def _make(node_id="node_8000", with_consensus=False, bc=None):
        bc = bc or build_chain(f"{node_id}_chain")
        registry = PeerRegistry(str(tmp_path / f"{node_id}_peers.json"))
        log = EventLog()
        cm = ConsensusManager(node_id, data_dir=str(tmp_path)) if with_consensus else None
        sm = SyncManager(registry, log, network, bc, node_id, consensus_manager=cm)
        return SimpleNamespace(sm=sm, bc=bc, registry=registry, log=log, cm=cm)
    return _make


@pytest.fixture
def add_peer():
    def _add(m, status="online", chain_length=0):
        peer = Peer("node_8001", PEER_URL, status=status, chain_length=chain_length)
        m.registry.add_peer(peer)
        return peer
    return _add


@pytest.fixture
def codes():
    return lambda log: [e["code"] for e in log.get_events(limit=500)]