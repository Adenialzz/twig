//! 普通任务在调用进程执行；后台仅承载需要持续通信的受管操作。
use crate::{
    Action,
    config::Project,
    daemon::{
        self,
        operations::{self, Command, Operation, store::Store},
        output::Output,
    },
    registry,
};
use anyhow::{Context, Result, ensure};
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::{Path, PathBuf},
};

type Records = BTreeMap<String, Operation>;
pub(crate) fn directory(registry: &Path) -> Result<PathBuf> {
    let paths = daemon::Paths::new(registry)?;
    Ok(paths
        .registry
        .parent()
        .context("配置缺少父目录")?
        .join("operations")
        .join(crate::config::repository_id(&paths.registry)))
}
pub fn execution_lock(registry: &Path) -> Result<File> {
    execution_lock_mode(registry, true)
}
fn execution_lock_mode(registry: &Path, wait: bool) -> Result<File> {
    let dir = directory(registry)?;
    fs::create_dir_all(dir.parent().unwrap())?;
    daemon::private_directory(&dir)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .mode(0o600)
        .open(dir.join("execution.lock"))?;
    let mode = libc::LOCK_EX | if wait { 0 } else { libc::LOCK_NB };
    if unsafe { libc::flock(lock.as_raw_fd(), mode) } != 0 {
        let error = std::io::Error::last_os_error();
        ensure!(
            error.kind() != std::io::ErrorKind::WouldBlock,
            "有操作正在执行，请稍后再打开任务"
        );
        return Err(error).context("无法锁定任务执行");
    }
    Ok(lock)
}
fn pending(records: &Records, action: &Action) -> Result<()> {
    ensure!(
        !records.values().any(|record| matches!(
            record.status.as_str(),
            "queued" | "running" | "needs_inspection"
        ) && operations::conflicts(&record.plan.action, action)),
        "同目标有结果待核对或正在执行的操作，请检查 twig operation ls"
    );
    Ok(())
}
pub fn check_pending(registry: &Path, action: &Action) -> Result<()> {
    let root = directory(registry)?;
    if !root.join("operations").try_exists()? && !root.join("operations.json").try_exists()? {
        return Ok(());
    }
    // 调用方持有执行锁，遗留本地 running 不可能仍在执行。
    let (store, mut records) = Store::open_active(&root)?;
    recover_saved(&store, &mut records)?;
    pending(&records, action)
}
fn check_backend_pending(registry: &Path, action: &Action) -> Result<()> {
    let paths = daemon::Paths::new(registry)?;
    // 在线后台的 queued 只是在等同一执行锁；离线遗留记录仍需核对。
    let offline = if paths.dir.try_exists()? {
        daemon::offline_lock(&paths, true)?
    } else {
        None
    };
    let mut backend = if offline.is_some() {
        Store::open_active(&paths.dir)?.1
    } else {
        Store::read_active(&paths.dir)?
    };
    if offline.is_some() {
        recover(&mut backend);
    } else {
        // worker 持锁到最终状态落盘；拿到锁仍见 running 说明结果未可靠保存。
        backend.retain(|_, record| record.status != "queued");
    }
    pending(&backend, action)?;
    drop(offline);
    Ok(())
}
pub(crate) fn managed(registry: &Path, action: &Action) -> Result<bool> {
    match action {
        Action::Agent(_) | Action::New { agent: true, .. } => Ok(true),
        Action::Open { project, name }
        | Action::Stop { project, name, .. }
        | Action::Rm {
            project,
            name: Some(name),
            ..
        } if name != "main" => {
            let entry = registry::entry(registry, project)?;
            let repository = Project::discover_at(&registry::expand(&entry.path)?, registry)?;
            Ok(repository
                .state()?
                .get(name)
                .is_some_and(|task| task.agent_thread.is_some()))
        }
        _ => Ok(false),
    }
}
pub fn client(registry: &Path, action: Action) -> Result<()> {
    let output = execute_with_progress(registry, action, true)?;
    print!("{}", output.stdout);
    eprint!("{}", output.stderr);
    if let Some((path, target)) = output.terminal {
        crate::console::run(registry.to_owned(), path, Some(target))?;
    }
    Ok(())
}
pub fn execute(registry: &Path, action: Action) -> Result<Output> {
    execute_with_progress(registry, action, false)
}
fn execute_with_progress(registry: &Path, mut action: Action, cli: bool) -> Result<Output> {
    if managed(registry, &action)? {
        return operations::execute_remote(registry, action, cli);
    }
    if matches!(action, Action::Ls { .. } | Action::State { .. }) {
        let (output, result) = daemon::output::capture(|| {
            crate::execute_business(registry.to_owned(), action, &Value::Null)
        });
        return daemon::output::checked(output, result);
    }
    if let Action::Add { path, root, .. } = &mut action {
        *path = registry::expand(path)?;
        *root = root.as_deref().map(registry::expand).transpose()?;
    }
    let mut plan = operations::prepare(registry, action)?;
    if !plan.branches.is_empty() {
        let base = match &plan.action {
            Action::New { base, .. } => base.clone(),
            _ => None,
        };
        let branch = crate::choose_branch(&plan.branches, &base)?;
        if let Action::New {
            expected_branch, ..
        } = &mut plan.action
        {
            *expected_branch = Some(serde_json::to_string(&(&plan.common, branch))?);
        }
    }
    if let Some(prompt) = &plan.prompt {
        crate::confirm(prompt, false)?;
    }
    match &mut plan.action {
        Action::Stop { yes, .. } => *yes = true,
        Action::Rm { options, .. } => options.yes = true,
        _ => {}
    }
    if cli && std::env::var_os("TWIG_OPERATION_PROGRESS").is_some() {
        eprintln!("操作进度：等待执行锁");
    }
    // 用户确认期间不持锁；所有资源写入都在相同执行锁内重新校验。
    let _lock = execution_lock_mode(registry, cli || !matches!(plan.action, Action::Open { .. }))?;
    ensure!(
        !managed(registry, &plan.action)?,
        "任务已变为受管任务，请重新执行并连接后台"
    );
    let (store, mut records) = Store::open_active(&directory(registry)?)?;
    for id in recover(&mut records) {
        store.save(&records[&id])?;
    }
    pending(&records, &plan.action)?;
    check_backend_pending(registry, &plan.action)?;
    ensure!(
        plan.expires >= operations::now(),
        "确认计划已过期，请重新确认"
    );
    ensure!(
        operations::fingerprint(registry, &plan.action)? == plan.fingerprint,
        "资源已变化，请重新确认操作"
    );
    if matches!(plan.action, Action::Open { .. }) && plan.fingerprint["window"].is_string() {
        let (output, result) = daemon::output::capture(|| {
            crate::execute_business(registry.to_owned(), plan.action, &plan.fingerprint)
        });
        return daemon::output::checked(output, result);
    }
    let id = format!("local-{}", crate::agent::message_id());
    records.insert(
        id.clone(),
        Operation {
            id: id.clone(),
            request: id.clone(),
            plan: plan.clone(),
            status: "running".into(),
            stages: vec![],
            output: Output::default(),
            error: None,
        },
    );
    store.save(&records[&id])?;
    if cli {
        eprintln!("操作 {id}");
    }
    let records = std::rc::Rc::new(std::cell::RefCell::new(records));
    let progress_records = records.clone();
    let progress_store = store.clone();
    let progress_id = id.clone();
    let persistence_failed = std::rc::Rc::new(std::cell::Cell::new(false));
    let progress_failed = persistence_failed.clone();
    operations::checkpoint(Some(Box::new(move |stage| {
        let mut records = progress_records.borrow_mut();
        records
            .get_mut(&progress_id)
            .unwrap()
            .stages
            .push(stage.into());
        let result = progress_store.save(&records[&progress_id]);
        if result.is_err() {
            progress_failed.set(true);
        }
        if cli && std::env::var_os("TWIG_OPERATION_PROGRESS").is_some() {
            eprintln!("操作进度：{stage}（{progress_id}）");
        }
        result
    })));
    let (output, result) = daemon::output::capture(|| {
        crate::execute_business(registry.to_owned(), plan.action, &plan.fingerprint)
    });
    operations::checkpoint(None);
    let mut records = records.borrow_mut();
    let record = records.get_mut(&id).unwrap();
    record.output = output.clone();
    record.status = if persistence_failed.get() {
        "needs_inspection"
    } else if result.is_ok() {
        "succeeded"
    } else {
        "failed"
    }
    .into();
    record.error = result.as_ref().err().map(|error| format!("{error:#}"));
    store.save(record).with_context(|| {
        format!(
            "{}{}{}\n操作 {id} 结果保存失败，请核对资源，不要重跑",
            output.stdout,
            output.stderr,
            record.error.as_deref().unwrap_or("")
        )
    })?;
    result.with_context(|| {
        format!(
            "{}{}操作 {id} 失败；twig operation show {id} 查看详情",
            output.stdout, output.stderr
        )
    })?;
    Ok(output)
}
pub(crate) fn recover_saved(store: &Store, records: &mut Records) -> Result<()> {
    for id in recover(records) {
        store.save(&records[&id])?;
    }
    Ok(())
}
fn recover(records: &mut Records) -> Vec<String> {
    let mut changed = Vec::new();
    for record in records
        .values_mut()
        .filter(|r| matches!(r.status.as_str(), "running" | "queued"))
    {
        changed.push(record.id.clone());
        record.status = "needs_inspection".into();
        record.error = Some("执行进程已退出，结果需核对；不会自动重跑".into());
    }
    changed
}
pub fn operation_cli(registry: &Path, command: Command) -> Result<()> {
    let root = directory(registry)?;
    let mut local = Store::read(&root)?;
    // 查询不创建文件；只有能取得执行锁时，才把中断记录解释为待核对。
    if !local.is_empty() {
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .open(directory(registry)?.join("execution.lock"))?;
        if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
            local = Store::read(&root)?;
            recover(&mut local);
        }
    }
    let paths = daemon::Paths::new(registry)?;
    let mut backend = Store::read(&paths.dir)?;
    if !backend.is_empty()
        && let Some(_offline) = daemon::offline_lock(&paths, false)?
    {
        backend = Store::read(&paths.dir)?;
        recover(&mut backend);
    }
    let result = match command {
        Command::Ls => {
            let mut records = backend;
            records.extend(local);
            serde_json::to_value(records)?
        }
        Command::Show { id } if local.contains_key(&id) => serde_json::to_value(&local[&id])?,
        Command::Show { id } => {
            let records = backend;
            serde_json::to_value(
                records
                    .get(&id)
                    .or_else(|| records.values().find(|r| r.request == id))
                    .context("未找到操作")?,
            )?
        }
        Command::Resolve { id, yes } if local.contains_key(&id) => {
            local[&id].check_resolvable()?;
            crate::confirm("已核对真实资源和遗留进程，并解除操作阻塞？", yes)?;
            let _lock = execution_lock(registry)?;
            let (store, mut records) = Store::open(&root)?;
            recover_saved(&store, &mut records)?;
            let record = records.get_mut(&id).context("操作不存在")?;
            operations::resolve(&store, record)?;
            Value::Null
        }
        Command::Resolve { id, yes } => {
            ensure!(backend.contains_key(&id), "操作不存在");
            // 在线直接 RPC，不等待无关操作的执行锁。离线判断只用于预检，确认后复查。
            {
                let Some(_offline) = daemon::offline_lock(&paths, true)? else {
                    return operations::remote_cli(registry, Command::Resolve { id, yes });
                };
                let mut records = Store::read_active(&paths.dir)?;
                recover(&mut records);
                records
                    .get(&id)
                    .or_else(|| backend.get(&id))
                    .context("操作不存在")?
                    .check_resolvable()?;
            }
            crate::confirm("已核对真实资源和遗留进程，并解除操作阻塞？", yes)?;
            // 与本地执行保持 execution -> maintenance 的取锁顺序。
            let execution = execution_lock(registry)?;
            let Some(_offline) = daemon::offline_lock(&paths, true)? else {
                drop(execution);
                return operations::remote_cli(registry, Command::Resolve { id, yes: true });
            };
            let (store, mut records) = Store::open(&paths.dir)?;
            recover_saved(&store, &mut records)?;
            let record = records.get_mut(&id).context("操作不存在")?;
            operations::resolve(&store, record)?;
            Value::Null
        }
    };
    println!("{}", serde_json::to_string_pretty(&result)?);
    Ok(())
}
pub fn query<T: DeserializeOwned>(registry: &Path, method: &str, value: Value) -> Result<T> {
    Ok(serde_json::from_value(daemon::queries::handle(
        registry, method, value,
    )?)?)
}
pub fn record_use(registry: &Path, project: &str, task: &str) -> Result<()> {
    let entry = registry::entry(registry, project)?;
    let repository = Project::discover_at(&registry::expand(&entry.path)?, registry)?;
    ensure!(
        crate::tmux::window(&repository.config()?, &repository, task)?.is_some(),
        "窗口已失效"
    );
    registry::record_use(registry, project, task)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn queued_backend_work_does_not_block_lock_owner_but_orphans_do() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let registry = temp.path().join("config.toml");
        let _execution = execution_lock(&registry).unwrap();
        let paths = daemon::Paths::new(&registry).unwrap();
        fs::create_dir_all(&paths.dir).unwrap();
        fs::set_permissions(&paths.dir, fs::Permissions::from_mode(0o700)).unwrap();
        let instance = daemon::Instance::acquire(&paths).unwrap();
        let (store, _) = Store::open(&paths.dir).unwrap();
        let action = Action::Open {
            project: "demo".into(),
            name: "main".into(),
        };
        let mut record = Operation {
            id: "queued".into(),
            request: "request".into(),
            status: "queued".into(),
            plan: operations::Plan {
                id: "plan".into(),
                expires: operations::now() + 60,
                action: action.clone(),
                fingerprint: Value::Null,
                branches: vec![],
                common: None,
                prompt: None,
            },
            stages: vec![],
            output: Output::default(),
            error: None,
        };
        store.save(&record).unwrap();
        check_backend_pending(&registry, &action).unwrap();
        record.status = "running".into();
        store.save(&record).unwrap();
        assert!(
            check_backend_pending(&registry, &action).is_err(),
            "锁已释放但结果未落盘须核对"
        );
        record.status = "queued".into();
        store.save(&record).unwrap();
        drop(instance);
        let reader = daemon::offline_lock(&paths, true).unwrap().unwrap();
        let (out, input) = std::sync::mpsc::channel();
        let registry_copy = registry.clone();
        let action_copy = action.clone();
        let worker = std::thread::spawn(move || {
            out.send(check_backend_pending(&registry_copy, &action_copy))
                .unwrap();
        });
        assert!(matches!(
            input.recv_timeout(std::time::Duration::from_millis(100)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        ));
        drop(reader);
        assert!(
            input
                .recv_timeout(std::time::Duration::from_secs(2))
                .unwrap()
                .is_err()
        );
        worker.join().unwrap();
        assert!(
            check_backend_pending(&registry, &action).is_err(),
            "后台退出后的排队记录仍需核对"
        );
    }

    #[test]
    fn backend_check_persists_recovery_of_interrupted_local_operations() {
        let temp = tempfile::tempdir().unwrap();
        let registry = temp.path().join("config.toml");
        let _lock = execution_lock(&registry).unwrap();
        let root = directory(&registry).unwrap();
        let (store, _) = Store::open(&root).unwrap();
        let action = Action::Open {
            project: "demo".into(),
            name: "main".into(),
        };
        let record = Operation {
            id: "local-test".into(),
            request: "request".into(),
            status: "running".into(),
            plan: operations::Plan {
                id: "plan".into(),
                expires: operations::now() + 60,
                action: action.clone(),
                fingerprint: Value::Null,
                branches: vec![],
                common: None,
                prompt: None,
            },
            stages: vec![],
            output: Output::default(),
            error: None,
        };
        store.save(&record).unwrap();
        assert!(check_pending(&registry, &action).is_err());
        let restored = Store::read(&root).unwrap();
        assert_eq!(restored["local-test"].status, "needs_inspection");
    }
}
