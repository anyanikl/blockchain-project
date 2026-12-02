import copy
import time

import pytest

from core.block import Block
from core.blockchain import Blockchain
from sync.consensus import ConsensusManager


def _proposal(m, tx):
    block = Block(index=len(m.bc.chain), timestamp=1792009999, transactions=[tx],
                  previous_hash=m.bc.chain[-1].hash)
    return m.cm.create_proposal(block.to_dict(), "node_8000")


def _restart_consensus(m, tmp_path, node_id="node_8000"):
    m.cm = ConsensusManager(node_id, data_dir=str(tmp_path))
    m.sm.consensus_manager = m.cm


def test_quorum_reached_when_one_regular_node_is_down(make_manager, make_tx):
    m = make_manager(with_consensus=True)
    p = _proposal(m, make_tx())
    m.sm.process_vote(p.proposal_id, "node_8000", "accept")
    m.sm.process_vote(p.proposal_id, "node_8001", "accept")
    assert len(m.bc.chain) == 2 and m.bc.chain[-1].status == "confirmed"


def test_no_quorum_when_only_leader_is_alive(make_manager, make_tx, codes):
    m = make_manager(with_consensus=True)
    p = _proposal(m, make_tx())
    m.sm.process_vote(p.proposal_id, "node_8000", "accept")
    assert len(m.bc.chain) == 1 and p.status == "pending"

    p.created_at = int(time.time()) - 31
    m.sm.check_timeouts()
    assert p.status == "rejected" and len(m.bc.chain) == 1
    assert "CONSENSUS_TIMEOUT" in codes(m.log)


def test_participant_accepts_valid_proposed_block(make_manager, next_block):
    m = make_manager()
    block = next_block(m.bc, status="pending")
    ok, code, _ = m.bc.validate_incoming_block(block.to_dict(), require_confirmed=False)
    assert (ok, code) == (True, "VALID")


def test_participant_rejects_tampered_block_with_reason(make_manager, next_block):
    m = make_manager()
    d = copy.deepcopy(next_block(m.bc, status="pending").to_dict())
    d["transactions"][0]["land_id"] = "ПОДМЕНА"
    ok, code, message = m.bc.validate_incoming_block(d, require_confirmed=False)
    assert ok is False and code == "BLOCK_HASH_MISMATCH" and message


def test_participant_rejects_block_that_does_not_link_to_chain(make_manager, make_tx):
    m = make_manager()
    block = Block(index=1, timestamp=1792000100, transactions=[make_tx()],
                  previous_hash="f" * 64, status="pending")
    ok, code, message = m.bc.validate_incoming_block(block.to_dict(), require_confirmed=False)
    assert ok is False and code == "PREV_HASH_MISMATCH" and message


def test_follower_accepts_committed_block_even_without_proposal(make_manager, build_chain,
                                                                next_block):
    leader_chain = build_chain("leader", 0)
    committed = next_block(leader_chain, status="confirmed")
    follower = make_manager(node_id="node_8001")

    ok, code, _ = follower.bc.receive_block(committed.to_dict())

    assert (ok, code) == (True, "ACCEPTED")
    assert len(follower.bc.chain) == 2 and follower.bc.is_valid().is_valid


def test_commit_proposal_confirms_and_is_not_restored_after_restart(make_manager, make_tx,
                                                                    tmp_path):
    m = make_manager(with_consensus=True)
    p = _proposal(m, make_tx())
    final = dict(p.block_data, status="confirmed")

    res = m.cm.commit_proposal(p.proposal_id, final)
    m.cm.clear_confirmed()

    assert res.status == "confirmed" and res.block_data == final
    _restart_consensus(m, tmp_path)
    assert m.cm.get_pending_proposals() == []


def test_commit_of_unknown_proposal_returns_none(make_manager):
    m = make_manager(with_consensus=True)
    assert m.cm.commit_proposal("nope", {"index": 1}) is None


def test_quorum_completes_after_restart_using_saved_vote(make_manager, make_tx, tmp_path):
    m = make_manager(with_consensus=True)
    p = _proposal(m, make_tx())
    m.sm.process_vote(p.proposal_id, "node_8001", "accept")
    assert len(m.bc.chain) == 1

    _restart_consensus(m, tmp_path)
    res = m.sm.process_vote(p.proposal_id, "node_8002", "accept")

    assert res["status"] == "success" and len(m.bc.chain) == 2


def test_node_remembers_its_vote_after_restart(make_manager, make_tx, tmp_path):
    m = make_manager(with_consensus=True)
    p = _proposal(m, make_tx())
    m.sm.process_vote(p.proposal_id, "node_8001", "accept")

    _restart_consensus(m, tmp_path)

    assert m.cm.has_voted(p.proposal_id, "node_8001")
    assert m.cm.get_proposal(p.proposal_id).votes["node_8001"] == "accept"


def test_late_vote_after_confirmation_and_restart_does_not_add_block_twice(make_manager,
                                                                           make_tx, tmp_path):
    m = make_manager(with_consensus=True)
    p = _proposal(m, make_tx())
    m.sm.process_vote(p.proposal_id, "node_8000", "accept")
    m.sm.process_vote(p.proposal_id, "node_8001", "accept")
    assert len(m.bc.chain) == 2

    _restart_consensus(m, tmp_path)
    res = m.sm.process_vote(p.proposal_id, "node_8002", "accept")

    assert res["status"] == "error" and len(m.bc.chain) == 2


def test_timed_out_proposal_is_not_revived_after_restart(make_manager, make_tx, tmp_path):
    m = make_manager(with_consensus=True)
    p = _proposal(m, make_tx())
    p.created_at = int(time.time()) - 31
    m.sm.check_timeouts()

    _restart_consensus(m, tmp_path)

    assert m.cm.get_pending_proposals() == []
    assert len(m.bc.chain) == 1
