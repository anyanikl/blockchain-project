import pytest

from core.block import Block
from sync.consensus import ConsensusManager


PEER_URL = "http://localhost:8001"


@pytest.fixture
def bc(build_chain):
    return build_chain("main", 0)


def test_unconfirmed_block_is_rejected(bc, next_block):
    d = next_block(bc, status="pending").to_dict()
    assert bc.validate_incoming_block(d)[:2] == (False, "BLOCK_NOT_CONFIRMED")


def test_chain_behind_when_block_is_from_the_future(bc, make_tx):
    block = Block(index=5, timestamp=1792000100, transactions=[make_tx()],
                  previous_hash="f" * 64, status="confirmed")
    assert bc.validate_incoming_block(block.to_dict())[:2] == (False, "CHAIN_BEHIND")


def test_fork_detected_for_block_from_other_branch(bc, add_block, make_tx):
    add_block(bc)
    other = Block(index=1, timestamp=1792000100, transactions=[make_tx()],
                  previous_hash=bc.chain[0].hash, status="confirmed")
    assert bc.validate_incoming_block(other.to_dict())[:2] == (False, "FORK_DETECTED")


def test_only_leader_can_propose(bc, make_tx_obj):
    bc.add_transaction(make_tx_obj())
    res = bc.mine_block("REGISTRAR", is_leader=False)
    assert res["status"] == "error" and res["error_code"] == "NOT_A_LEADER"


def test_leader_creates_proposal_but_block_not_in_chain(bc, make_tx_obj, tmp_path):
    cm = ConsensusManager("node_8000", True, str(tmp_path))
    bc.add_transaction(make_tx_obj())
    res = bc.mine_block("REGISTRAR", is_leader=True, consensus_manager=cm)
    assert res["status"] == "success" and len(bc.chain) == 1
    p = cm.get_proposal(res["proposal_id"])
    assert p.status == "pending" and p.block_data["index"] == 1


def test_mining_blocked_when_node_is_behind(bc, make_tx_obj, monkeypatch, tmp_path):
    class FakeNN:
        def __init__(self, peers): pass
        def get_peer_status(self, url): return {"chain_length": 99}

    monkeypatch.setattr("network.node_network.NodeNetwork", FakeNN)
    bc.peers = [PEER_URL]
    bc.add_transaction(make_tx_obj())
    res = bc.mine_block("REGISTRAR", is_leader=True,
                        consensus_manager=ConsensusManager("n", True, str(tmp_path)))
    assert res["error_code"] == "CHAIN_BEHIND"