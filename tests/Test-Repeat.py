"""Repeat an observed refill transition without sending any game input."""
from pathlib import Path
import sys
from types import SimpleNamespace as NS
from unittest import TestCase, main
from unittest.mock import Mock

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import Start
entry=Start.prepare()
from Campaign.repeat import Repeat
from witchalice.flows.quest import TaskError
from witchalice.waiting import FakeClock, Cancel, Cancelled


class RepeatChecks(TestCase):
    def setUp(self):
        self.device=NS(screenshot=Mock(return_value='run.again'))
        self.leave=Mock()
        self.point=Mock()
        self.log=Mock()
        self.clock=FakeClock(0)
        self.loop=NS(device=self.device,classifier=NS(classify=lambda f:(f,1)),
                     cancel=Cancel(),clock=self.clock,log=self.log,_rotation_verified=True,
                     _leave=self.leave,_leave_point=self.point,bond_full=[],ended_early=None,
                     to_swap=set(),to_feed=set(),search=None)
        self.worker=object()
        app=NS(accounts=NS(active_id='test'),_worker=lambda _:self.worker)
        self.r=NS(account='test',worker=self.worker,app=app,stopped=False,check_files=Mock(),
                  candidate=NS(file='one'),id='offline',repeat_file=None)
        self.repeat=Repeat(self.r,self.loop)

    def yes(self):
        self.loop._leave('run.again.yes','run.again')

    def test_return_after_apple_transient_settlement(self):
        self.yes()
        for page in ('run.again','loading','support.loading','support.list'):
            self.device.screenshot.return_value=page
            self.yes()
            self.leave.assert_called_once_with('run.again.yes','run.again')
            self.assertEqual(self.r.repeat_file,'one')
            self.assertFalse(self.loop._rotation_verified)
        self.loop._leave_point((1,1),'support.list','the support core')
        self.repeat.matched()
        self.assertTrue(self.loop._rotation_verified)
        self.assertIsNone(self.r.repeat_file)
        self.assertEqual(self.point.call_count,1)

    def test_cannot_assume_yes_from_a_changed_image_or_already_picked_row(self):
        self.device.screenshot.return_value='loading'
        with self.assertRaises(TaskError): self.yes()
        self.leave.assert_not_called()
        self.device.screenshot.return_value='run.again'
        self.yes()
        self.repeat.picked=True
        self.device.screenshot.return_value='support.list'
        with self.assertRaises(TaskError): self.yes()
        self.assertEqual(self.leave.call_count,1)

    def test_cancel_or_conflicting_page_is_not_a_refill(self):
        self.yes()
        for page in ('battle.command','apple.confirm','party','unknown','quest.list'):
            self.device.screenshot.return_value=page
            with self.assertRaises(TaskError): self.yes()
        self.device.screenshot.return_value='loading'
        self.loop.cancel.set()
        with self.assertRaises(Cancelled): self.yes()
        self.assertEqual(self.leave.call_count,1)

    def test_first_normal_support_then_verified_party_can_continue(self):
        self.loop._rotation_verified=False
        self.loop._leave_point((1,1),'support.list','the support core')
        self.repeat.matched()
        with self.assertRaises(TaskError): self.yes()
        self.loop._rotation_verified=True
        self.yes()
        self.leave.assert_called_once_with('run.again.yes','run.again')
        self.assertFalse(self.repeat.picked)
        self.loop._leave_point((1,1),'support.list','the support core')
        self.clock.sleep(12,self.loop.cancel)
        with self.assertRaises(TaskError): self.yes()
        self.assertEqual(self.leave.call_count,1)

    def test_refill_blackout_observes_without_repeating_yes(self):
        self.yes()
        for page in ('support.list','loading','support.loading','run.again'):
            self.clock.sleep(11,self.loop.cancel)
            self.device.screenshot.side_effect=['unknown']*5+[page]
            self.yes()
            self.assertEqual(self.leave.call_count,1)
            self.assertEqual(self.repeat.retries,0)
        self.assertFalse(self.loop._rotation_verified)
        self.assertEqual(self.r.repeat_file,'one')

    def test_unknown_requires_pending_and_is_bounded(self):
        self.device.screenshot.return_value='unknown'
        with self.assertRaises(TaskError): self.yes()
        self.assertEqual(self.clock.now(),0)
        self.device.screenshot.return_value='run.again'
        self.yes()
        self.device.screenshot.return_value='unknown'
        with self.assertRaises(TaskError): self.yes()
        self.assertEqual(self.clock.now(),5)
        for screen in ('apple.confirm','battle.command','quest.list'):
            self.device.screenshot.side_effect=['unknown',screen]
            with self.assertRaises(TaskError): self.yes()
        self.assertEqual(self.leave.call_count,1)

    def test_blackout_stops_on_account_change(self):
        self.yes()
        def changed():
            self.r.app.accounts.active_id='other'
            return 'unknown'
        self.device.screenshot.side_effect=changed
        with self.assertRaises(TaskError): self.yes()
        self.assertEqual(self.leave.call_count,1)
        self.assertLess(self.clock.now(),1)

    def test_only_three_retry_intervals_and_new_run_resets(self):
        self.yes()
        for index in range(3):
            self.clock.sleep(9,self.loop.cancel)
            self.yes()
            self.assertEqual(self.leave.call_count,index+1)
            self.clock.sleep(1,self.loop.cancel)
            self.yes()
            self.assertEqual(self.leave.call_count,index+2)
        self.clock.sleep(11,self.loop.cancel)
        with self.assertRaises(TaskError): self.yes()
        self.assertEqual(self.leave.call_count,4)
        self.loop._leave_point((1,1),'support.list','the support core')
        self.repeat.matched()
        self.yes()
        self.assertEqual(self.repeat.retries,0)
        self.assertEqual(self.leave.call_count,5)

    def test_original_task_and_bond_guards_still_apply(self):
        self.yes()
        self.device.screenshot.return_value='support.list'
        self.loop.bond_full=[6]
        with self.assertRaises(TaskError): self.yes()
        self.loop.bond_full=[]
        self.r.app.accounts.active_id='other'
        with self.assertRaises(TaskError): self.yes()
        self.assertEqual(self.leave.call_count,1)


if __name__=='__main__':
    main(verbosity=2)
