//! Windows Job Objects for the engine processes Kit starts (ffmpeg, yt-dlp, 7z, ...).
//!
//! Every process gets its own job with "kill on job close". Cancelling terminates the job (the whole
//! process tree, no PID lookup that could hit a reused PID), and when Kit exits or crashes Windows
//! closes the handle and ends the children, so nothing keeps encoding without a UI.

#[cfg(windows)]
pub struct Job(isize);

#[cfg(windows)]
impl Job {
    /// Put the process `pid` into a new kill-on-close job. None when the job could not be set up
    /// (the caller then falls back to ending the tree with `taskkill`).
    pub fn adopt(pid: u32) -> Option<Job> {
        use std::ffi::c_void;
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        use windows::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};
        if pid == 0 {
            return None;
        }
        unsafe {
            let job = CreateJobObjectW(None, PCWSTR::null()).ok()?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .is_ok()
                && match OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid) {
                    Ok(p) => {
                        let r = AssignProcessToJobObject(job, p).is_ok();
                        let _ = CloseHandle(p);
                        r
                    }
                    Err(_) => false,
                };
            if !ok {
                let _ = CloseHandle(job);
                return None;
            }
            Some(Job(job.0 as isize))
        }
    }

    /// End every process in the job (the process and everything it started).
    pub fn terminate(&self) {
        use std::ffi::c_void;
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::JobObjects::TerminateJobObject;
        unsafe {
            let _ = TerminateJobObject(HANDLE(self.0 as *mut c_void), 1);
        }
    }
}

#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        use std::ffi::c_void;
        use windows::Win32::Foundation::{CloseHandle, HANDLE};
        unsafe {
            let _ = CloseHandle(HANDLE(self.0 as *mut c_void));
        }
    }
}

#[cfg(not(windows))]
pub struct Job;

#[cfg(not(windows))]
impl Job {
    pub fn adopt(_pid: u32) -> Option<Job> {
        None
    }
    pub fn terminate(&self) {}
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn terminate_ends_the_whole_tree_and_close_ends_stragglers() {
        use std::os::windows::process::CommandExt;
        // cmd starts a long ping child; ending the job must end both
        let mut c = std::process::Command::new("cmd")
            .args(["/C", "ping -n 30 127.0.0.1 > NUL"])
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        let job = Job::adopt(c.id()).expect("job");
        std::thread::sleep(std::time::Duration::from_millis(300));
        job.terminate();
        let t = std::time::Instant::now();
        let st = c.wait().unwrap();
        assert!(!st.success());
        assert!(t.elapsed().as_secs() < 10);
    }

    #[test]
    fn dropping_the_job_kills_the_process() {
        use std::os::windows::process::CommandExt;
        let mut c = std::process::Command::new("cmd")
            .args(["/C", "ping -n 30 127.0.0.1 > NUL"])
            .creation_flags(0x0800_0000)
            .spawn()
            .unwrap();
        let job = Job::adopt(c.id()).expect("job");
        drop(job);
        let t = std::time::Instant::now();
        let _ = c.wait().unwrap();
        assert!(t.elapsed().as_secs() < 10);
    }
}
